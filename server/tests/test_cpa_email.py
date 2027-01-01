import base64
import json
from datetime import date
from email import policy
from email.parser import BytesParser
from io import BytesIO
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi import FastAPI, HTTPException
from openpyxl import load_workbook
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import cpa_email
from app.core.config import settings
from app.core.database import engine, get_db
from app.core.dependencies import get_current_verified_user
from app.models.audit_log import AuditLog
from app.models.company import Company
from app.models.cpa_email import CpaEmailSettings
from app.models.payroll import PayrollLineItem, PayrollRun, PayrollStatus, PayrollType
from app.models.user import User, UserRole
from app.services import cpa_gmail


@pytest.fixture
def gmail(monkeypatch):
    monkeypatch.setattr(settings, "CPA_GMAIL_CLIENT_ID", "client")
    monkeypatch.setattr(settings, "CPA_GMAIL_CLIENT_SECRET", "test")
    monkeypatch.setattr(settings, "CPA_GMAIL_ENCRYPTION_KEY", Fernet.generate_key().decode())
    fake = SimpleNamespace(messages=[], status=200, verified=True)

    def request(req):
        if str(req.url) == cpa_gmail.TOKEN_URL:
            fields = parse_qs(req.content.decode())
            if "code" in fields:
                assert fields["code_verifier"] and fields["redirect_uri"][0].endswith("/settings/cpa/callback")
            else:
                assert fields["refresh_token"] == ["personal-grant"]
            return httpx.Response(200, json={"refresh_token": "personal-grant", "access_token": "access",
                                             "scope": cpa_gmail.SEND_SCOPE})
        if req.url.path == "/v1/userinfo":
            return httpx.Response(200, json={"email": "owner@example.org", "email_verified": fake.verified})
        if req.url.path == "/revoke":
            assert req.content == b"token=personal-grant"
            return httpx.Response(200)
        assert str(req.url) == cpa_gmail.SEND_URL
        assert req.headers["Authorization"] == "Bearer access"
        raw = base64.urlsafe_b64decode(json.loads(req.content)["raw"])
        fake.messages.append(BytesParser(policy=policy.default).parsebytes(raw))
        if not fake.status:
            raise httpx.ReadTimeout("test")
        return httpx.Response(fake.status, json={"id": "accepted"} if fake.status == 200 else {})

    client = httpx.AsyncClient
    monkeypatch.setattr(cpa_gmail.httpx, "AsyncClient",
                        lambda **kwargs: client(transport=httpx.MockTransport(request), **kwargs))
    return fake


@pytest.fixture
async def payroll():
    try:
        async with engine.connect() as conn:
            tx = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                cid = uuid4()
                db.add(Company(id=cid, name="Test", slug=cid.hex, settings_json={}))
                await db.flush()
                users = [User(id=uuid4(), company_id=cid, name=name, email=f"{uuid4()}@example.org",
                              role=UserRole.ADMIN, password_hash="unused") for name in ("Avery", "Blair")]
                db.add_all(users)
                await db.flush()
                run = PayrollRun(id=uuid4(), company_id=cid, generated_by=users[0].id, payroll_type=PayrollType.WEEKLY,
                                 period_start_date=date(2026, 12, 21), period_end_date=date(2026, 12, 27),
                                 status=PayrollStatus.FINALIZED)
                db.add(run)
                await db.flush()
                for user, method in zip(users, ("Check", "Cash")):
                    db.add(PayrollLineItem(payroll_run_id=run.id, company_id=cid, employee_id=user.id,
                                           pay_rate_cents=600, total_pay_cents=3825,
                                           details_json={"payment_method": method, "pay_method": "PER_ROOM",
                                                         "rooms_cleaned": 4}))
                await db.commit()
                yield db, run, *users
            await tx.rollback()
    finally:
        await engine.dispose()


async def link(user, db):
    auth = cpa_gmail.authorization(user)
    query = parse_qs(urlparse(auth["url"]).query)
    assert query["code_challenge_method"] == ["S256"]
    assert query["access_type"] == ["offline"]
    return await cpa_email.connect(cpa_email.Connection(state=auth["state"], code="test"), user, db)


def message(**fields):
    return cpa_email.Message(**{"sender": "owner@example.org", "recipient": "cpa@example.org",
                                "subject": "Payroll", "body": "Please see attachment.", **fields})


async def test_connect_send_resend_and_disconnect(payroll, gmail):
    db, run, admin, other = payroll
    await cpa_email.save(cpa_email.Preferences(recipient="cpa@example.org", recipient_name="Pat",
                                              template="Hello {name} · {period}"), admin, db)
    prefs = await link(admin, db)
    assert prefs["sender"] == "owner@example.org" and "encrypted_token" not in prefs
    assert "personal-grant" not in (await db.get(CpaEmailSettings, (admin.company_id, admin.id))).encrypted_token
    assert not (await cpa_email.settings(other, db))["sender"]
    preview = await cpa_email.preview(run.id, admin, db)
    assert preview["body"] == "Hello Pat · Dec 21, 2026 – Dec 27, 2026"
    assert not preview["previous"]
    assert await cpa_email.send(run.id, message(), admin, db) == {"sent": True}
    email = gmail.messages[0]
    assert email["From"] == prefs["sender"] and email["To"] == prefs["recipient"]
    assert email["Subject"] == "Payroll"
    attachment, = email.iter_attachments()
    assert attachment.get_filename() == preview["filename"]
    ws = load_workbook(BytesIO(attachment.get_payload(decode=True)), data_only=True).active
    assert (ws["B10"].value, ws["B11"].value, ws["I22"].value) == ("Avery", None, 38.25)
    assert (ws["C10"].value, ws["D10"].value) == (38.25, 1)
    previous = (await cpa_email.preview(run.id, other, db))["previous"]
    assert previous["sent"] and previous["recipient"] == "cpa@example.org"
    assert (await db.get(AuditLog, previous["id"])).actor_user_id == admin.id
    with pytest.raises(HTTPException, match="already"):
        await cpa_email.send(run.id, message(), admin, db)
    assert len(gmail.messages) == 1
    await cpa_email.send(run.id, message(resend_of=previous["id"]), admin, db)
    with pytest.raises(HTTPException, match="already"):
        await cpa_email.send(run.id, message(resend_of=previous["id"]), admin, db)
    assert len(gmail.messages) == 2
    result = await cpa_email.disconnect(admin, db)
    assert result["revoked"] and result["sender"] is None and result["recipient"] == prefs["recipient"]


async def test_reject_wrong_account_draft_void_and_no_checks(payroll, gmail):
    db, run, admin, other = payroll
    await link(admin, db)
    for user in [admin, other]:
        with pytest.raises(HTTPException, match="connection changed"):
            await cpa_email.send(run.id, message(sender="spoof@example.org" if user == admin else "owner@example.org"), user, db)
    with pytest.raises(HTTPException, match="not found"):
        await cpa_email.send(run.id, message(), SimpleNamespace(company_id=uuid4()), db)
    for status in (PayrollStatus.DRAFT, PayrollStatus.VOID):
        run.status = status
        await db.commit()
        with pytest.raises(HTTPException, match="finalized"):
            await cpa_email.send(run.id, message(), admin, db)
    run.status = PayrollStatus.FINALIZED
    for line in run.line_items:
        line.details_json = {"payment_method": "Cash"}
    await db.commit()
    with pytest.raises(HTTPException, match="No check"):
        await cpa_email.send(run.id, message(), admin, db)
    assert not gmail.messages


async def test_failure_and_uncertain_delivery(payroll, gmail):
    db, run, admin, _ = payroll
    await link(admin, db)
    gmail.status = 403
    with pytest.raises(HTTPException, match="rejected"):
        await cpa_email.send(run.id, message(), admin, db)
    assert (await db.scalar(select(AuditLog).where(AuditLog.entity_id == run.id))).action == "CPA_EMAIL_FAILED"
    gmail.status = 0
    with pytest.raises(HTTPException, match="Sent folder"):
        await cpa_email.send(run.id, message(), admin, db)
    previous = (await cpa_email.preview(run.id, admin, db))["previous"]
    assert not previous["sent"] and not previous["pending"]
    with pytest.raises(HTTPException, match="already"):
        await cpa_email.send(run.id, message(), admin, db)
    assert len(gmail.messages) == 2


async def test_in_flight_reservation_blocks_second_admin_even_with_confirmation(payroll, gmail):
    db, run, admin, other = payroll
    await link(other, db)
    log = AuditLog(company_id=admin.company_id, actor_user_id=admin.id, entity_type="payroll_run",
                   entity_id=run.id, action="CPA_EMAIL_SENDING",
                   metadata_json={"recipient": "cpa@example.org", "sender": "another@example.org"})
    db.add(log)
    await db.commit()
    preview = await cpa_email.preview(run.id, other, db)
    assert preview["previous"]["pending"]
    with pytest.raises(HTTPException, match="already"):
        await cpa_email.send(run.id, message(resend_of=log.id), other, db)
    assert not gmail.messages


async def test_unconfigured_gmail_leaves_downloads_available(payroll, monkeypatch):
    db, run, admin, _ = payroll
    monkeypatch.setattr(settings, "CPA_GMAIL_CLIENT_ID", None)
    assert not (await cpa_email.settings(admin, db))["configured"]
    with pytest.raises(HTTPException) as exc:
        await cpa_email.start(admin)
    assert exc.value.status_code == 503
    from app.api.v1.endpoints.payroll import export_payroll_endpoint
    response = await export_payroll_endpoint(str(run.id), "cpa", admin, db)
    assert response.status_code == 200


async def test_oauth_bound_to_admin_and_verified_account(gmail):
    user = SimpleNamespace(id=uuid4(), company_id=uuid4())
    state = cpa_gmail.authorization(user)["state"]
    with pytest.raises(HTTPException):
        await cpa_gmail.connect(SimpleNamespace(id=uuid4(), company_id=user.company_id), state, "code")
    gmail.verified = False
    with pytest.raises(HTTPException, match="verified"):
        await cpa_gmail.connect(user, state, "code")


async def test_payroll_permission_alone_does_not_allow_cpa_email():
    app = FastAPI()
    app.include_router(cpa_email.router, prefix="/admin/payroll")
    app.dependency_overrides[get_current_verified_user] = lambda: SimpleNamespace(
        role=UserRole.DEVELOPER, payroll_only=False, company_id=uuid4())
    app.dependency_overrides[get_db] = lambda: None
    async with httpx.AsyncClient(app=app, base_url="http://test") as client:
        assert (await client.get("/admin/payroll/cpa-email")).status_code == 403


@pytest.mark.parametrize("fields", [
    {"subject": "Payroll\r\nBcc: outside@example.org"},
    {"recipient": "a@example.org,b@example.org"},
    {"recipient": "a@example.org\nCc: b@example.org"},
    {"filename": "other.xlsx"},
])
def test_single_recipient_no_header_injection_or_custom_attachments(fields):
    with pytest.raises(ValidationError):
        message(**fields)


async def test_draft_cpa_sample_only_sends_fictional_workbook_to_saved_address(payroll, gmail):
    db, run, admin, _ = payroll
    run.status = PayrollStatus.DRAFT
    await db.commit()
    await link(admin, db)
    await cpa_email.save(cpa_email.Preferences(recipient="cpa@example.org", recipient_name="Real CPA",
                                              template="Private payroll text"), admin, db)
    request = cpa_email.SampleRequest(sender="owner@example.org", recipient="cpa@example.org")
    assert await cpa_email.send_sample(request, admin, db) == {"sent": True}
    email, = gmail.messages
    assert email["From"] == "owner@example.org" and email["To"] == "cpa@example.org"
    assert not email["Cc"] and not email["Bcc"]
    assert "[TEST]" in email["Subject"]
    body = email.get_body().get_content()
    assert "fictional" in body and "Private payroll text" not in body
    file, = email.iter_attachments()
    assert file.get_filename() == "TEST_sample_payroll_cpa.xlsx"
    sheet = load_workbook(BytesIO(file.get_payload(decode=True)), data_only=True).active
    assert sheet["B1"].value == "TEST - DO NOT PROCESS"
    assert sheet["B2"].value == "Sample Inn (fictional)"
    assert [sheet[f"B{i}"].value for i in range(10, 14)] == [f"Sample Employee {x}" for x in "ABCD"]
    assert sheet["B14"].value is None and sheet["I22"].value == 3130
    await db.refresh(run)
    assert run.status == PayrollStatus.DRAFT and await cpa_email._previous(db, run) is None
    with pytest.raises(HTTPException) as retry:
        await cpa_email.send_sample(request, admin, db)
    assert retry.value.status_code == 429 and len(gmail.messages) == 1


async def test_sample_rejects_unconnected_stale_and_arbitrary_recipients(payroll, gmail):
    db, _, admin, _ = payroll
    request = cpa_email.SampleRequest(sender="owner@example.org", recipient="wrong@example.org")
    with pytest.raises(HTTPException, match="Connect Gmail"):
        await cpa_email.send_sample(request, admin, db)
    await link(admin, db)
    await cpa_email.save(cpa_email.Preferences(recipient="saved@example.org", template="Message"), admin, db)
    with pytest.raises(HTTPException, match="settings changed"):
        await cpa_email.send_sample(request, admin, db)
    with pytest.raises(ValidationError):
        cpa_email.SampleRequest(sender="owner@example.org", recipient="saved@example.org", run_id=uuid4())
    assert gmail.messages == []
