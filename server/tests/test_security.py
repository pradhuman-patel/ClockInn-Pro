import ssl
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pyotp
import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import delete

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.dependencies import get_current_user
from app.core.pin_attempts import reserve
from app.core.postgres_tls import connection_options
from app.core.redaction import redact
from app.core.security import get_password_hash, get_pin_hash
from app.models.session import Session
from app.models.user import User, UserRole
from app.schemas.auth import LoginRequest
from app.services.auth_service import login, refresh_access_token, logout
from app.services.password_reset_service import verify_otp_and_reset_password


def test_tls_and_logging():
    url = "postgresql://db.example.supabase.co/db?sslmode=disable"
    clean, opts = connection_options(url)
    assert "sslmode" not in clean
    assert opts["ssl"].check_hostname and opts["ssl"].verify_mode == ssl.CERT_REQUIRED
    assert connection_options(url, sync=True)[1]["sslmode"] == "verify-full"
    msg = redact("a@example.org 123456 48.34567 Authorization: Bearer secret")
    assert not any(value in msg for value in ["example", "123456", "34567", "secret"])


async def test_pin_limit():
    with patch.object(settings, "REDIS_URL", None):
        scope = str(uuid.uuid4())
        for _ in range(10):
            success = await reserve(scope)
            await success()
        for _ in range(settings.PIN_ATTEMPTS_LIMIT):
            await reserve(scope)
        with pytest.raises(HTTPException) as error:
            await reserve(scope)
        assert error.value.status_code == 429


@pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                    reason="Requires separate integration database")
async def test_mfa_session_and_reset():
    uid = uuid.uuid4()
    email = f"{uid}@example.org"
    password = "Test-only!49367"
    request = Request({"type": "http", "method": "GET", "path": "/api/v1/users/me", "headers": []})

    async def sign_in(code=None):
        async with AsyncSessionLocal() as db:
            return await login(db, LoginRequest(email=email, password=password, mfa_code=code))

    async def authenticate(token):
        async with AsyncSessionLocal() as db:
            return await get_current_user(request, HTTPAuthorizationCredentials(scheme="Bearer", credentials=token), db)

    with patch.object(settings, "REDIS_URL", None), patch.object(settings, "REQUIRE_PRIVILEGED_MFA", True), \
            patch.object(settings, "MFA_ENCRYPTION_KEY", Fernet.generate_key().decode()), \
            patch("app.services.email_service.email_service.send_verification_email", return_value=True) as mail:
        try:
            async with AsyncSessionLocal.begin() as db:
                db.add(User(id=uid, email=email, name="Test", role=UserRole.DEVELOPER,
                            password_hash=get_password_hash(password)))
            with pytest.raises(HTTPException) as challenge:
                await sign_in()
            assert challenge.value.detail["stage"] == "email"
            with pytest.raises(HTTPException) as setup:
                await sign_in(mail.await_args.args[1])
            details = setup.value.detail
            assert details["stage"] == "setup" and details["qr"]
            code = pyotp.TOTP(details["secret"]).now()
            _, access, refresh = await sign_in(code)
            assert (await authenticate(access)).id == uid
            with pytest.raises(HTTPException):
                await sign_in(code)
            async with AsyncSessionLocal() as db:
                rotated, cookie = await refresh_access_token(db, refresh)
                await logout(db, cookie)
            for token in (rotated, access):
                with pytest.raises(HTTPException):
                    await authenticate(token)
            recovery = details["recovery"][0]
            _, access, refresh = await sign_in(recovery)
            with pytest.raises(HTTPException):
                await sign_in(recovery)
            async with AsyncSessionLocal.begin() as db:
                user = await db.get(User, uid)
                user.password_reset_otp_hash = get_pin_hash("123456")
                user.password_reset_otp_expires_at = datetime.now(timezone.utc) + timedelta(minutes=5)
            async with AsyncSessionLocal() as db:
                ok, reason = await verify_otp_and_reset_password(db, email, "123456", "Another!39577Pass")
                assert ok, reason
            with pytest.raises(HTTPException):
                await authenticate(access)
            async with AsyncSessionLocal() as db:
                with pytest.raises(HTTPException):
                    await refresh_access_token(db, refresh)
        finally:
            async with AsyncSessionLocal.begin() as db:
                await db.execute(delete(Session).where(Session.user_id == uid))
                await db.execute(delete(User).where(User.id == uid))
            await engine.dispose()


def test_ingress_address_policy():
    from app.core.network import get_client_ip
    request = Request({"type": "http", "client": ("192.0.2.1", 1234),
                       "headers": [(b"x-forwarded-for", b"192.0.2.2, 192.0.2.3")]})
    with patch.object(settings, "TRUSTED_PROXY_HOPS", 0):
        assert get_client_ip(request) == "192.0.2.1"
    with patch.object(settings, "TRUSTED_PROXY_HOPS", 1):
        assert get_client_ip(request) == "192.0.2.3"


def test_production_guards():
    from app.core.config import Settings
    config = dict(ENVIRONMENT="production", FRONTEND_URL="https://example.org",
                  CORS_ORIGINS=["https://example.org"], SECRET_KEY="x" * 40,
                  DATABASE_URL="postgresql://localhost/test", REDIS_URL="redis://localhost",
                  MFA_ENCRYPTION_KEY=Fernet.generate_key().decode())
    enabled = Settings(_env_file=None, **config)
    assert enabled.REQUIRE_PRIVILEGED_MFA and enabled.COOKIE_SECURE
    for change in ({"MFA_ENCRYPTION_KEY": None}, {"RATE_LIMIT_ENABLED": False},
                   {"REDIS_URL": None}, {"CORS_ORIGINS": ["http://localhost:3000"]}):
        with pytest.raises(ValueError):
            Settings(_env_file=None, **{**config, **change})


@pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                    reason="Requires separate integration database")
async def test_http_session_and_authorization():
    from httpx import AsyncClient
    from main import app
    from app.models.company import Company
    uid, cid = uuid.uuid4(), uuid.uuid4()
    email = f"{uid}@example.org"
    password = "Test-only!49367"
    with patch.object(settings, "REDIS_URL", None):
        try:
            async with AsyncSessionLocal.begin() as db:
                db.add(Company(id=cid, slug=cid.hex, name="Security test",
                               settings_json={"email_verification_required": False}))
                await db.flush()
                db.add(User(id=uid, company_id=cid, email=email, name="Test", role=UserRole.HOUSEKEEPING,
                            pin_hash=get_pin_hash("1234"), password_hash=get_password_hash(password)))
            async with AsyncClient(app=app, base_url="https://example.org/api/v1/") as client:
                response = await client.post("auth/login", json={"email": email, "password": password})
                assert response.status_code == 200
                assert "httponly" in response.headers["set-cookie"].lower()
                assert "no-store" in response.headers["cache-control"]
                rejected = await client.post("auth/refresh", headers={"origin": "https://other.example"})
                assert rejected.status_code == 403
                refreshed = await client.post("auth/refresh", json={})
                assert refreshed.status_code == 200
                client.headers["Authorization"] = "Bearer " + refreshed.json()["access_token"]
                assert (await client.get("users/me")).status_code == 200
                assert (await client.get("developer/security-summary")).status_code == 403
                assert (await client.get("developer/storage")).status_code == 403
                async with AsyncSessionLocal.begin() as db:
                    company = await db.get(Company, cid)
                    company.settings_json = {**company.settings_json, "geofence_enabled": True,
                                             "office_latitude": 37, "office_longitude": -121,
                                             "retain_punch_location": False, "cash_drawer_enabled": False}
                location = {"latitude": "37", "longitude": "-121", "action": "in"}
                with patch("app.services.company_service.employee_may_punch", return_value=True):
                    now = datetime.now(timezone.utc)
                    for stale in [now - timedelta(minutes=10), now + timedelta(minutes=10)]:
                        location["captured_at"] = stale.isoformat()
                        denied = await client.post("time/punch-me-simple", json=location)
                        assert denied.status_code == 400
                    location["captured_at"] = now.isoformat()
                    async with AsyncSessionLocal.begin() as db:
                        company = await db.get(Company, cid)
                        company.settings_json = {**company.settings_json, "geofence_enabled": False,
                                                 "portal_office_punch_in": True, "kiosk_allowed_ips": ["192.0.2.1"]}
                    endpoint = "time/punch-me-simple"
                    with patch("app.api.v1.endpoints.time.get_client_ip", return_value="192.0.2.2"):
                        assert (await client.post(endpoint, json=location)).status_code == 403
                        assert (await client.post(endpoint, json={})).status_code == 403
                        pin_attempt = await client.post("time/punch-me", json={**location, "pin": "1234"})
                        assert pin_attempt.status_code == 403 and "office network" in pin_attempt.text
                    with patch("app.api.v1.endpoints.time.get_client_ip", return_value="192.0.2.1"):
                        assert (await client.post(endpoint, json={"action": "in"})).status_code == 400
                        pin_attempt = await client.post("time/punch-me", json={"pin": "1234"})
                        assert pin_attempt.status_code == 400 and "location" in pin_attempt.text
                        with patch("app.services.company_service.get_company_admin_emails", return_value=[]):
                            assert (await client.post(endpoint, json={**location, "latitude": "38"})).status_code == 403
                        result = await client.post(endpoint, json=location)
                    assert (await client.post(endpoint, json={"action": "out"})).is_success
                    assert result.is_success
                    assert result.json()["clock_in_latitude"] is None
                assert (await client.post("auth/logout", json={})).is_success
                assert (await client.get("users/me")).status_code == 401
        finally:
            async with AsyncSessionLocal.begin() as db:
                await db.execute(delete(Session).where(Session.user_id == uid))
                from app.models.time_entry import TimeEntry
                await db.execute(delete(TimeEntry).where(TimeEntry.company_id == cid))
                await db.execute(delete(User).where(User.id == uid))
                await db.execute(delete(Company).where(Company.id == cid))
            await engine.dispose()


@pytest.mark.asyncio
async def test_company_mfa_switch_preserves_developer_protection():
    from app.models.company import Company
    from app.services.mfa import required
    from app.api.v1.endpoints.developer import CompanyCheck, set_company_check
    cid = uuid.uuid4()
    developer = User(id=uuid.uuid4(), role=UserRole.DEVELOPER)
    admin = User(role=UserRole.ADMIN, company_id=cid, mfa_state="enrolled")
    try:
        async with AsyncSessionLocal.begin() as db:
            db.add(Company(id=cid, slug=cid.hex, name="Policy test", settings_json={}))
        with patch.object(settings, "MFA_ENCRYPTION_KEY", Fernet.generate_key().decode()):
            for enabled in (False, True):
                async with AsyncSessionLocal() as db:
                    await set_company_check(CompanyCheck(key="company_mfa", enabled=enabled, company_id=cid), developer, db)
                    assert await required(db, admin) is enabled
                    assert await required(db, developer)
                    assert admin.mfa_state == "enrolled"
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(Company).where(Company.id == cid))
        await engine.dispose()


@pytest.mark.parametrize("key", [
    "new_password", "current_password", "access_token", "refresh_token", "client_secret",
    "token", "code", "state", "mfa_code", "recovery_codes", "new_pin", "otp",
])
def test_private_fields_stay_out_of_logs(key):
    for text in (f"{key}=private-value", f'{{"{key}": "private-value"}}'):
        assert "private-value" not in redact(text)


async def test_auth_browser_policy():
    from httpx import ASGITransport, AsyncClient
    from main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="https://example.org") as client:
        for headers in ({"origin": "https://other.invalid"}, {"sec-fetch-site": "cross-site"}):
            response = await client.post("/api/v1/auth/login", headers=headers)
            assert response.status_code == 403
            assert "no-store" in response.headers["cache-control"]
            assert response.headers["referrer-policy"] == "no-referrer"
        with patch.object(settings, "ENVIRONMENT", "production"):
            response = await client.get("/api/v1/auth/public-config", headers={"x-forwarded-proto": "http"})
            assert response.status_code == 400 and "location" not in response.headers
        with patch("app.middleware.rate_limit.check_rate_limit_async", return_value=(False, "strict")):
            response = await client.post("/api/v1/auth/login", headers={"origin": settings.FRONTEND_URL})
            assert response.status_code == 429
            assert response.headers["access-control-allow-origin"] == settings.FRONTEND_URL
            assert "no-store" in response.headers["cache-control"]


def test_password_operations_use_request_bodies():
    from main import app

    paths = app.openapi()["paths"]
    for path, name in (
        ("/auth/set-password/info", "token"),
        ("/users/admin/employees/{employee_id}/reset-password", "new_password"),
    ):
        route = paths["/api/v1" + path]
        assert "get" not in route
        assert "application/json" in route["post"]["requestBody"]["content"]
        assert all(p["name"] != name for p in route["post"].get("parameters", []))
