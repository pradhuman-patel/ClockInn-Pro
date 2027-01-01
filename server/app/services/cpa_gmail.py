"""Personal Gmail grants for CPA mail, isolated from the application's mailer."""
import base64
import hashlib
import json
import secrets
from email.message import EmailMessage
from email.policy import SMTP
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from pydantic import EmailStr, TypeAdapter, ValidationError

from app.core.config import settings

TOKEN_URL = "https://oauth2.googleapis.com/token"
SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send"
SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
RECONNECT = "Reconnect Gmail in CPA email settings."
UNKNOWN = "Gmail did not confirm the send. Check your Sent folder before sending again."


def configured():
    try:
        _cipher()
        return True
    except HTTPException:
        return False


def _cipher():
    if settings.CPA_GMAIL_CLIENT_ID and settings.CPA_GMAIL_CLIENT_SECRET and settings.CPA_GMAIL_ENCRYPTION_KEY:
        try:
            return Fernet(settings.CPA_GMAIL_ENCRYPTION_KEY.encode())
        except ValueError:
            pass
    raise HTTPException(503, "Gmail for CPA email has not been configured.")


def _redirect():
    return settings.FRONTEND_URL.rstrip("/") + "/settings/cpa/callback"


def _protect(user, purpose, **data):
    payload = [str(user.company_id), str(user.id), purpose, data]
    return _cipher().encrypt(json.dumps(payload).encode()).decode()


def _read(user, purpose, value, ttl=None):
    try:
        company, owner, kind, data = json.loads(_cipher().decrypt(value.encode(), ttl=ttl))
        if (company, owner, kind) != (str(user.company_id), str(user.id), purpose):
            raise InvalidToken
        return data
    except (InvalidToken, ValueError):
        raise HTTPException(400, RECONNECT) from None


def authorization(user):
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    state = _protect(user, "connect", verifier=verifier)
    query = urlencode({
        "client_id": settings.CPA_GMAIL_CLIENT_ID, "redirect_uri": _redirect(),
        "scope": f"openid email {SEND_SCOPE}", "response_type": "code", "state": state,
        "access_type": "offline", "prompt": "consent select_account",
        "code_challenge": challenge, "code_challenge_method": "S256",
    })
    return {"url": "https://accounts.google.com/o/oauth2/v2/auth?" + query, "state": state}


async def _request(client, method, url, **kwargs):
    sending = url == SEND_URL
    try:
        response = await client.request(method, url, **kwargs)
        if response.status_code in (400, 401, 403) and not sending:
            raise HTTPException(400, RECONNECT)
        if 400 <= response.status_code < 500 and sending:
            raise HTTPException(502, "Gmail rejected the email. Check the address and Gmail connection.")
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict):
            raise ValueError
        return data
    except (httpx.HTTPError, ValueError):
        raise HTTPException(504 if sending else 502, UNKNOWN if sending else "Cannot reach Google. Try again.") from None


async def _token(client, **fields):
    return await _request(client, "POST", TOKEN_URL, data={
        "client_id": settings.CPA_GMAIL_CLIENT_ID,
        "client_secret": settings.CPA_GMAIL_CLIENT_SECRET,
        **fields,
    })


async def connect(user, state, code):
    verifier = _read(user, "connect", state, ttl=600)["verifier"]
    async with httpx.AsyncClient(timeout=12) as client:
        tokens = await _token(client, grant_type="authorization_code", code=code,
                              redirect_uri=_redirect(), code_verifier=verifier)
        if not tokens.get("refresh_token") or not tokens.get("access_token") or SEND_SCOPE not in tokens.get("scope", "").split():
            raise HTTPException(400, "Connect Gmail and allow sending email.")
        profile = await _request(client, "GET", "https://openidconnect.googleapis.com/v1/userinfo",
                                 headers={"Authorization": "Bearer " + tokens["access_token"]})
        try:
            sender = TypeAdapter(EmailStr).validate_python(profile.get("email"))
        except ValidationError:
            raise HTTPException(400, RECONNECT) from None
        if profile.get("email_verified") is not True:
            raise HTTPException(400, "Choose a verified Gmail address.")
        return sender, _protect(user, "grant", sender=sender, token=tokens["refresh_token"])


async def revoke(user, encrypted_token):
    try:
        grant = _read(user, "grant", encrypted_token)
        async with httpx.AsyncClient(timeout=8) as client:
            result = await client.post("https://oauth2.googleapis.com/revoke", data={"token": grant["token"]})
            return result.is_success
    except (httpx.HTTPError, HTTPException):
        return False


async def send(user, encrypted_token, sender, recipient, subject, body, filename, attachment):
    grant = _read(user, "grant", encrypted_token)
    if grant["sender"] != sender:
        raise HTTPException(409, RECONNECT)
    message = EmailMessage(policy=SMTP)
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)
    message.add_attachment(attachment, maintype="application",
                           subtype="vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename=filename)
    raw = base64.urlsafe_b64encode(message.as_bytes()).decode()
    async with httpx.AsyncClient(timeout=20) as client:
        tokens = await _token(client, grant_type="refresh_token", refresh_token=grant["token"])
        if not tokens.get("access_token"):
            raise HTTPException(400, RECONNECT)
        result = await _request(client, "POST", SEND_URL, json={"raw": raw},
                                headers={"Authorization": "Bearer " + tokens["access_token"]})
        if not result.get("id"):
            raise HTTPException(504, UNKNOWN)
        return result["id"]
