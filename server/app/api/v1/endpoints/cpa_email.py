"""Company-admin CPA email settings, preview and delivery."""
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from email_validator import validate_email, EmailNotValidError
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.dependencies import get_current_admin, get_db, require_permission
from app.excel_templates.cpa_payroll import generate_cpa_workbook, sample_cpa_workbook
from app.models.audit_log import AuditLog
from app.models.cpa_email import CpaEmailSettings
from app.models.payroll import PayrollRun, PayrollStatus, PayrollLineItem
from app.models.user import User
from app.services import cpa_gmail

router = APIRouter(dependencies=[Depends(require_permission("payroll"))])
DEFAULT_TEMPLATE = "Hi {name},\n\nPlease find attached the payroll report for {period}.\n\nThank you."
ATTEMPTS = ("CPA_EMAIL_SENDING", "CPA_EMAIL_SENT", "CPA_EMAIL_UNKNOWN")
SAMPLE_FILENAME = "TEST_sample_payroll_cpa.xlsx"


class Connection(BaseModel):
    code: str = Field(min_length=1, max_length=4096)
    state: str = Field(min_length=1, max_length=2048)


class Address(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    recipient: str = Field(max_length=320)

    @field_validator("recipient")
    @classmethod
    def single_address(cls, value):
        try:
            return validate_email(value, check_deliverability=False, allow_smtputf8=False).normalized
        except EmailNotValidError:
            raise ValueError("Enter one email address.") from None


class Preferences(Address):
    recipient_name: str = Field(default="", max_length=120, pattern=r"^[^\r\n]*$")
    template: str = Field(min_length=1, max_length=3000)


class Message(Address):
    sender: str = Field(max_length=320)
    subject: str = Field(min_length=1, max_length=180, pattern=r"^[^\x00-\x1f\x7f]+$")
    body: str = Field(min_length=1, max_length=5000)
    resend_of: UUID | None = None


async def _preferences(db, user):
    prefs = await db.get(CpaEmailSettings, (user.company_id, user.id))
    return prefs or CpaEmailSettings(company_id=user.company_id, user_id=user.id)


def _public(prefs):
    return {
        "configured": cpa_gmail.configured(),
        "sender": prefs.sender,
        "recipient": prefs.recipient or "",
        "recipient_name": prefs.recipient_name or "",
        "template": prefs.template or DEFAULT_TEMPLATE,
    }


@router.get("/cpa-email")
async def settings(user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    return _public(await _preferences(db, user))


@router.put("/cpa-email")
async def save(data: Preferences, user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    prefs = await _preferences(db, user)
    prefs.recipient, prefs.recipient_name, prefs.template = data.recipient, data.recipient_name, data.template
    db.add(prefs)
    await db.commit()
    return _public(prefs)


@router.post("/cpa-email/connect")
async def start(user: User = Depends(get_current_admin)):
    return cpa_gmail.authorization(user)


@router.post("/cpa-email/callback")
async def connect(data: Connection, user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    await db.commit()  # Release the auth query connection before calling Google.
    sender, encrypted = await cpa_gmail.connect(user, data.state, data.code)
    prefs = await _preferences(db, user)
    prefs.sender, prefs.encrypted_token = sender, encrypted
    db.add(prefs)
    await db.commit()
    return _public(prefs)


@router.delete("/cpa-email/connection")
async def disconnect(user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    prefs = await _preferences(db, user)
    token = prefs.encrypted_token
    prefs.sender = prefs.encrypted_token = None
    await db.commit()
    revoked = not token or await cpa_gmail.revoke(user, token)
    return {**_public(prefs), "revoked": revoked}


class SampleRequest(Address):
    sender: str = Field(max_length=320)


@router.post("/cpa-email/test")
async def send_sample(data: SampleRequest, user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    # No run ID, uploaded file, message or saved template enters the sample path.
    prefs = await db.get(CpaEmailSettings, (user.company_id, user.id), with_for_update=True)
    if not prefs or not prefs.sender or not prefs.encrypted_token:
        raise HTTPException(409, "Connect Gmail in CPA email settings.")
    if prefs.sender != data.sender or not prefs.recipient or prefs.recipient != data.recipient:
        raise HTTPException(409, "Email settings changed. Reopen the test preview.")
    now = datetime.now(timezone.utc)
    recent = await db.scalar(select(AuditLog.id).where(
        AuditLog.company_id == user.company_id, AuditLog.actor_user_id == user.id,
        AuditLog.entity_type == "cpa_email_test", AuditLog.created_at >= now - timedelta(minutes=1),
    ).limit(1))
    if recent:
        raise HTTPException(429, "A test was just requested. Check your inbox before trying again.")
    sample = sample_cpa_workbook().getvalue()
    log = AuditLog(
        company_id=user.company_id, actor_user_id=user.id, action="CPA_TEST_SENDING",
        entity_type="cpa_email_test", created_at=now,
        metadata_json={"sender": prefs.sender, "recipient": data.recipient, "filename": SAMPLE_FILENAME},
    )
    db.add(log)
    await db.commit()
    try:
        message_id = await cpa_gmail.send(
            user, prefs.encrypted_token, prefs.sender, data.recipient,
            "[TEST] ClockInn CPA payroll sample",
            "This is a Gmail delivery test from ClockInn. The attached Excel file contains only "
            "fictional payroll data. Please do not process it.",
            SAMPLE_FILENAME, sample,
        )
    except HTTPException as exc:
        log.action = "CPA_TEST_UNKNOWN" if exc.status_code == 504 else "CPA_TEST_FAILED"
        await db.commit()
        raise
    log.action = "CPA_TEST_SENT"
    log.metadata_json = {**log.metadata_json, "gmail_message_id": message_id}
    await db.commit()
    return {"sent": True}


async def _run(db, user, run_id, *, sending=False):
    query = select(PayrollRun).where(PayrollRun.company_id == user.company_id, PayrollRun.id == run_id)
    if sending:
        query = query.options(
            selectinload(PayrollRun.line_items).selectinload(PayrollLineItem.employee),
            selectinload(PayrollRun.company),
        ).with_for_update()
    run = await db.scalar(query.execution_options(populate_existing=True))
    if run is None:
        raise HTTPException(404, "Payroll run not found.")
    if run.status != PayrollStatus.FINALIZED:
        raise HTTPException(409, "Only finalized payroll can be emailed.")
    return run


def _filename(run):
    return f"payroll_cpa_{run.period_start_date}_{run.period_end_date}.xlsx"


async def _previous(db, run):
    return await db.scalar(select(AuditLog).where(
        AuditLog.company_id == run.company_id, AuditLog.entity_type == "payroll_run",
        AuditLog.entity_id == run.id, AuditLog.action.in_(ATTEMPTS),
    ).order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(1))


def _pending(log):
    return log.action == "CPA_EMAIL_SENDING" and log.created_at > datetime.now(timezone.utc) - timedelta(minutes=3)


@router.get("/runs/{run_id}/cpa-email")
async def preview(run_id: UUID, user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    run = await _run(db, user, run_id)
    prefs = _public(await _preferences(db, user))
    period = f"{run.period_start_date:%b %d, %Y} – {run.period_end_date:%b %d, %Y}"
    previous = await _previous(db, run)
    return {
        **prefs, "filename": _filename(run), "subject": f"Payroll | {period}",
        "body": prefs["template"].replace("{period}", period).replace("{name}", prefs["recipient_name"] or "there"),
        "previous": None if not previous else {
            "id": previous.id, "at": previous.created_at, "recipient": previous.metadata_json["recipient"],
            "sender": previous.metadata_json["sender"], "pending": _pending(previous),
            "sent": previous.action == "CPA_EMAIL_SENT",
        },
    }


@router.post("/runs/{run_id}/cpa-email")
async def send(run_id: UUID, data: Message, user: User = Depends(get_current_admin), db: AsyncSession = Depends(get_db)):
    # Serialize reservations across admins. Never hold the run lock during Gmail I/O.
    run = await _run(db, user, run_id, sending=True)
    prefs = await _preferences(db, user)
    if not prefs.encrypted_token or data.sender != prefs.sender:
        raise HTTPException(409, "Gmail connection changed. Reopen the email preview.")
    previous = await _previous(db, run)
    if previous and (_pending(previous) or data.resend_of != previous.id):
        raise HTTPException(409, "This payroll already has a send attempt. Reopen the preview before resending.")
    attachment = generate_cpa_workbook(run)
    if attachment is None:
        raise HTTPException(422, "No check payments on this run.")
    filename = _filename(run)
    log = AuditLog(
        id=uuid4(), company_id=user.company_id, actor_user_id=user.id,
        entity_type="payroll_run", entity_id=run_id, action="CPA_EMAIL_SENDING",
        created_at=datetime.now(timezone.utc),
        metadata_json={"sender": prefs.sender, "recipient": data.recipient, "filename": filename},
    )
    db.add(log)
    await db.commit()
    try:
        message_id = await cpa_gmail.send(user, prefs.encrypted_token, prefs.sender, data.recipient,
                                          data.subject, data.body, filename, attachment.getvalue())
    except HTTPException as exc:
        log.action = "CPA_EMAIL_UNKNOWN" if exc.status_code == 504 else "CPA_EMAIL_FAILED"
        await db.commit()
        raise
    log.action = "CPA_EMAIL_SENT"
    log.metadata_json = {**log.metadata_json, "gmail_message_id": message_id}
    await db.commit()
    return {"sent": True}
