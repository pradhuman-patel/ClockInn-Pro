"""PostgreSQL outbox. Queue the event in the same transaction as the punch."""
import asyncio
import logging

from sqlalchemy import select, text

from app.core.database import AsyncSessionLocal
from app.models.cash_drawer import CashDrawerSession
from app.models.company import Company
from app.models.time_entry import TimeEntry
from app.models.user import User, UserRole, UserStatus

logger = logging.getLogger(__name__)


async def enqueue(db, entry, *, closed):
    admins = await db.scalars(select(User.id).where(
        User.company_id == entry.company_id, User.role == UserRole.ADMIN,
        User.status == UserStatus.ACTIVE, User.email != "",
    ))
    jobs = [dict(entry=entry.id, closed=closed, admin=admin) for admin in admins]
    if jobs:
        await db.execute(text("""
            INSERT INTO punch_notifications (entry_id, closed, recipient_id)
            VALUES (:entry, :closed, :admin) ON CONFLICT DO NOTHING
        """), jobs)


async def process_one(db, mailer):
    from app.services.time_entry_service import _send_punch_email

    job = (await db.execute(text("""
        SELECT * FROM punch_notifications WHERE due <= now() AND attempts < 4
        ORDER BY due, closed LIMIT 1 FOR UPDATE SKIP LOCKED
    """))).mappings().first()
    if not job:
        return False
    entry = await db.get(TimeEntry, job["entry_id"])
    admin = await db.get(User, job["recipient_id"])
    sent = True
    if (entry and admin and admin.company_id == entry.company_id and admin.email
            and admin.role == UserRole.ADMIN and admin.status == UserStatus.ACTIVE):
        company = await db.get(Company, entry.company_id)
        employee = await db.get(User, entry.employee_id)
        drawer = None
        if job["closed"]:
            drawer = await db.scalar(select(CashDrawerSession).where(CashDrawerSession.time_entry_id == entry.id))
        if employee and employee.company_id == entry.company_id and company:
            try:
                sent = await _send_punch_email(
                    db, company=company, employee=employee, entry=entry, cash_session=drawer,
                    recipient=admin.email, closed=job["closed"], mailer=mailer,
                )
            except Exception:
                logger.exception("Punch notification failed for entry %s", entry.id)
                sent = False
    if sent:
        statement = "DELETE FROM punch_notifications"
    else:
        statement = """UPDATE punch_notifications SET attempts = attempts + 1,
            due = now() + interval '30 seconds' * power(4, attempts)"""
        if job["attempts"] == 3:
            logger.error("Exhausted punch notification retries for %s", job["entry_id"])
    await db.execute(text(statement + """
        WHERE entry_id=:entry_id AND closed=:closed AND recipient_id=:recipient_id
    """), dict(job))
    return True


async def run_worker():
    from app.services.email_service import EmailService

    mailer = None
    while True:
        try:
            if mailer is None:
                mailer = await asyncio.to_thread(EmailService, background=True)
            async with AsyncSessionLocal.begin() as db:
                processed = await process_one(db, mailer)
            if not processed:
                await asyncio.sleep(2)
        except Exception:
            logger.exception("Punch notification worker failed")
            await asyncio.sleep(10)
