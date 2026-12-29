"""Password-verified enrollment followed by authenticator or single-use recovery."""
import base64
import hashlib
import io
import json
import secrets
import time

import pyotp
import qrcode
from cryptography.fernet import Fernet
from fastapi import HTTPException

from app.core.config import settings
from app.core.security import get_pin_hash, verify_pin
from app.models.user import UserRole

PRIVILEGED = {UserRole.DEVELOPER, UserRole.ADMIN, UserRole.MANAGER}


async def required(db, user):
    from sqlalchemy import select
    from app.models.company import Company
    if user.role == UserRole.DEVELOPER:
        return True
    if user.company_id:
        mode = await db.scalar(select(Company.settings_json["company_mfa"].as_boolean()).where(
            Company.id == user.company_id))
        if mode is not None:
            return mode
    return bool(user.mfa_state) or (settings.REQUIRE_PRIVILEGED_MFA and user.role in PRIVILEGED)


def cipher():
    if not settings.MFA_ENCRYPTION_KEY:
        raise HTTPException(503, "Authenticator enrollment is unavailable. Contact support.")
    return Fernet(settings.MFA_ENCRYPTION_KEY.encode())


def save(user, state):
    state["uid"] = str(user.id)
    user.mfa_state = cipher().encrypt(json.dumps(state).encode()).decode()


def read(user):
    if not user.mfa_state:
        return {}
    state = json.loads(cipher().decrypt(user.mfa_state.encode()))
    if state["uid"] != str(user.id):
        raise HTTPException(403, "Invalid authenticator enrollment")
    return state


def digest(code):
    return hashlib.sha256(code.encode()).hexdigest()


async def challenge(db, user, stage, message, **extra):
    await db.commit()
    raise HTTPException(403, {"error": "MFA_REQUIRED", "stage": stage, "message": message, **extra},
                        headers={"Cache-Control": "no-store"})


async def verify_login(db, user, request):
    """Caller holds a user row lock until the login or challenge commits."""
    from app.services.email_service import email_service
    from app.services.session_security import security_event

    now = int(time.time())
    state = read(user)
    stage = state.get("stage", "email")
    code = (request.mfa_code or "").strip()
    if state.get("locked_until", 0) > now:
        raise HTTPException(429, "Too many verification attempts. Try again in ten minutes.")
    if stage != "active" and (state.get("expires", 0) <= now or state.get("email") != user.email):
        state, stage = {}, "email"
    if stage == "email" and (not state or request.resend):
        if state.get("sent", 0) + 60 > now:
            raise HTTPException(429, "Wait a minute before requesting another code.")
        otp = f"{secrets.randbelow(1000000):06d}"
        save(user, {"stage": "email", "email": user.email, "otp": get_pin_hash(otp),
                    "expires": now + 600, "sent": now, "attempts": state.get("attempts", 0)})
        if not await email_service.send_verification_email(user.email, otp):
            raise HTTPException(503, "Cannot send the enrollment code. Please try again.")
        await challenge(db, user, "email", "Enter the six-digit code sent to your work email.")
    if stage == "setup" and not code:
        # A fresh browser must prove email ownership again before seeing a seed.
        save(user, {})
        await challenge(db, user, "email", "Request another email code to restart enrollment.")
    if not code:
        await challenge(db, user, stage, "Enter your authenticator code or a recovery code."
                        if stage == "active" else "Enter the code sent to your work email.")
    if stage == "email" and verify_pin(code, state["otp"]):
        secret = pyotp.random_base32()
        recovery = [secrets.token_hex(10) for _ in range(8)]
        save(user, {"stage": "setup", "email": user.email, "expires": now + 600, "secret": secret,
                    "recovery": [digest(item) for item in recovery]})
        uri = pyotp.TOTP(secret).provisioning_uri(user.email, issuer_name="ClockInn Pro")
        png = io.BytesIO()
        qrcode.make(uri).save(png, format="PNG")
        await challenge(db, user, "setup", "Scan the QR code, save your recovery codes and enter the authenticator code.",
                        qr=base64.b64encode(png.getvalue()).decode(), secret=secret, recovery=recovery)
    if stage in ("setup", "active"):
        totp = pyotp.TOTP(state["secret"])
        step = now // totp.interval
        valid = next((tick for tick in (step, step - 1, step + 1)
                      if tick > state.get("last_step", -1) and code.isascii()
                      and secrets.compare_digest(totp.at(tick * totp.interval), code)), None)
        backup = digest(code.lower())
        if valid is not None or (stage == "active" and backup in state["recovery"]):
            if valid is None:
                state["recovery"].remove(backup)
                security_event(db, user, "auth.recovery_code_used")
            else:
                state["last_step"] = valid
            if stage == "setup":
                from app.services.session_security import invalidate_credentials
                from datetime import datetime, timezone
                await invalidate_credentials(db, user)
                user.email_verified, user.verification_required = True, False
                user.last_verified_at = datetime.now(timezone.utc)
                user.verification_pin_hash = user.verification_expires_at = None
                security_event(db, user, "auth.mfa_enrolled")
            state.update(stage="active", attempts=0, locked_until=0)
            state.pop("email", None)
            save(user, state)
            return
    state["attempts"] = state.get("attempts", 0) + 1
    if state["attempts"] >= 5:
        security_event(db, user, "auth.mfa_locked")
        state.update(locked_until=now + 600, attempts=0)
    save(user, state)
    await challenge(db, user, stage, "Invalid or previously used code. Try a new code.")
