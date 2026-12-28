"""Run only in a migrated test database with no notification worker."""
import asyncio
import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import text

from app.core.database import AsyncSessionLocal, engine
from app.models.company import Company
from app.models.time_entry import TimeEntry, TimeEntrySource
from app.models.user import User, UserRole, UserStatus
from app.services.punch_queue import process_one
from app.services.time_entry_service import punch
from app.services.export_service import generate_excel_report

pytestmark = pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                                reason="Requires separate integration database")


async def test_concurrent_punch_and_delivery():
    company_id, staff, admin = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    async with AsyncSessionLocal.begin() as db:
        db.add(Company(id=company_id, slug=company_id.hex, name="Test", settings_json={"cash_drawer_enabled": False}))
        await db.flush()
        for uid, role in [(staff, UserRole.HOUSEKEEPING), (admin, UserRole.ADMIN)]:
            db.add(User(id=uid, role=role, name="Test", email=f"{uid}@example.org",
                        company_id=company_id, password_hash="unused"))

    async def record(action, key):
        async with AsyncSessionLocal() as db:
            return await punch(db, company_id, staff, None, "", TimeEntrySource.WEB, True,
                               request_id=key, action=action, latitude="37", longitude="-121", accuracy=12)

    try:
        with patch("app.services.company_service.employee_may_punch", return_value=True):
            key = uuid.uuid4()
            first, retry = await asyncio.gather(record("in", key), record("in", key))
            assert first.id == retry.id
            assert first.clock_in_accuracy == 12
            with pytest.raises(HTTPException) as exc:
                await record("in", uuid.uuid4())
            assert exc.value.status_code == 409
            closed = await record("out", uuid.uuid4())
            assert closed.id == first.id and closed.clock_out_at
        mailer = AsyncMock()
        mailer.send_shift_summary_to_admins.return_value = False
        async with AsyncSessionLocal.begin() as db:
            company = await db.get(Company, company_id)
            company.settings_json = {**company.settings_json, "punch_map_emails": False}
            await db.flush()
            assert await process_one(db, mailer)
            for side in ("in", "out"):
                assert mailer.send_shift_summary_to_admins.await_args.kwargs[f"clock_{side}_location"] == (None, None)
            assert mailer.send_shift_summary_to_admins.await_args.kwargs["clock_out_at"] is None
            assert await db.scalar(text("SELECT max(attempts) FROM punch_notifications WHERE entry_id=:id"),
                                   {"id": closed.id}) == 1
            recipient = await db.get(User, admin)
            recipient.status = UserStatus.INACTIVE
            await db.flush()
            assert await process_one(db, mailer)
            assert mailer.send_shift_summary_to_admins.await_count == 1
            day = datetime.now(timezone.utc).date()
            assert (await generate_excel_report(db, company_id, [staff], day, day)).getbuffer().nbytes
            from app.services.user_service import get_user_by_id
            assert await get_user_by_id(db, staff, uuid.uuid4()) is None
            assert (await get_user_by_id(db, staff, company_id)).id == staff
    finally:
        async with AsyncSessionLocal.begin() as db:
            for model in (TimeEntry, User):
                await db.execute(model.__table__.delete().where(model.company_id == company_id))
            await db.execute(Company.__table__.delete().where(Company.id == company_id))
        await engine.dispose()


async def test_email_change_requires_new_address_code():
    from app.api.v1.endpoints.me import change_me_email
    from app.core.security import get_password_hash
    from app.schemas.user import ChangeEmailRequest

    uid = uuid.uuid4()
    old, new = f"old-{uid}@example.org", f"new-{uid}@example.org"
    body = ChangeEmailRequest(new_email=new, current_password="test-only")
    try:
        async with AsyncSessionLocal.begin() as db:
            db.add(User(id=uid, name="Test", email=old, role=UserRole.DEVELOPER,
                        password_hash=get_password_hash(body.current_password)))
        async with AsyncSessionLocal() as db:
            user = await db.get(User, uid)
            with patch("app.services.email_service.email_service.send_verification_email",
                       return_value=False):
                with pytest.raises(HTTPException) as exc:
                    await change_me_email(body, user, db)
                assert exc.value.status_code == 503
            await db.refresh(user)
            assert user.email == old and user.pending_email is None
            with patch("app.services.email_service.email_service.send_verification_email",
                       return_value=True) as send:
                await change_me_email(body, user, db)
                assert user.email == old and user.pending_email == new
                code = send.await_args.args[1]
            body.code = "000000" if code != "000000" else "111111"
            with pytest.raises(HTTPException):
                await change_me_email(body, user, db)
            assert user.email == old
            body.code = code
            result = await change_me_email(body, user, db)
            assert result["verified"] and user.email == new and user.pending_email is None
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(User.__table__.delete().where(User.id == uid))
        await engine.dispose()


async def test_review_and_reports_split_hours_in_company_zone():
    from datetime import date
    from openpyxl import load_workbook
    from app.models.payroll import PayrollType
    from app.models.time_entry import TimeEntryStatus
    from app.services.export_service import generate_pdf_report
    from app.services.payroll_review_service import build_payroll_review_preview
    from app.services.time_entry_service import get_admin_time_entries

    company_id, staff = uuid.uuid4(), uuid.uuid4()
    async with AsyncSessionLocal() as db:
        try:
            company = Company(id=company_id, slug=company_id.hex, name="Test",
                              settings_json={"timezone": "America/Los_Angeles", "payroll_week_start_day": 0})
            db.add(company)
            await db.flush()
            db.add(User(id=staff, role=UserRole.HOUSEKEEPING, name="Payroll", email=f"{staff}@example.org",
                        company_id=company_id, password_hash="unused", pay_rate_cents=2000))
            await db.flush()
            db.add(TimeEntry(company_id=company_id, employee_id=staff, status=TimeEntryStatus.CLOSED,
                             clock_in_at=datetime(2026, 12, 28, 6, tzinfo=timezone.utc),
                             clock_out_at=datetime(2026, 12, 28, 14, tzinfo=timezone.utc)))
            await db.flush()
            for start, end, hours in [(date(2026, 12, 21), date(2026, 12, 27), 2),
                                      (date(2026, 12, 28), date(2027, 1, 3), 6)]:
                preview = await build_payroll_review_preview(db, company, PayrollType.WEEKLY, start)
                row = preview["employees"][0]
                assert row["total_minutes"] == row["entries"][0]["minutes"] == hours * 60
                workbook = load_workbook(await generate_excel_report(db, company_id, [staff], start, end))
                assert float(workbook["Summary"]["B2"].value) == hours
                report = await generate_pdf_report(db, company_id, [staff], start, end)
                assert report.read(4) == b"%PDF"
                _, count = await get_admin_time_entries(db, company_id, from_date=start, to_date=end)
                assert count == (1 if hours == 2 else 0)
        finally:
            await db.rollback()
    await engine.dispose()


async def test_queued_messages_keep_distinct_maps_after_shift_closes():
    import base64
    import email
    import io
    from datetime import timedelta
    from unittest.mock import MagicMock
    from PIL import Image
    from app.services.email_service import EmailService
    from app.services.punch_queue import enqueue

    async def tile(client, x, y):
        return Image.new("RGB", (256, 256), "white")

    company_id, staff, admin = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    async with AsyncSessionLocal() as db:
        try:
            db.add(Company(id=company_id, slug=company_id.hex, name="Demo"))
            await db.flush()
            for uid, role in ((admin, UserRole.ADMIN), (staff, UserRole.HOUSEKEEPING)):
                db.add(User(id=uid, company_id=company_id, role=role, name="Sample",
                            email=f"{uid}@example.org", password_hash="unused"))
            await db.flush()
            now = datetime.now(timezone.utc)
            entry = TimeEntry(company_id=company_id, employee_id=staff,
                              clock_in_at=now - timedelta(hours=8), clock_out_at=now,
                              clock_in_latitude="37", clock_in_longitude="-121",
                              clock_out_latitude="38", clock_out_longitude="-122")
            db.add(entry)
            await db.flush()
            await enqueue(db, entry, closed=False)
            await enqueue(db, entry, closed=True)
            with patch.object(EmailService, "_initialize_service"):
                mailer = EmailService(background=True)
            mailer.service = MagicMock()
            send = mailer.service.users.return_value.messages.return_value.send
            send.return_value.execute.return_value = {"id": "mock"}
            with patch.object(mailer, "_refresh_token_if_needed", return_value=True), \
                 patch.object(mailer, "_record_delivery", new_callable=AsyncMock) as log, \
                 patch("app.services.punch_map._tile", side_effect=tile):
                for key, expected, other in [("clock_in", "37.000000", "38.000000"),
                                             ("shift_summary", "38.000000", "37.000000")]:
                    assert await process_one(db, mailer)
                    assert log.await_args.kwargs["template_key"] == key
                    assert log.await_args.kwargs["status"] == "sent"
                    raw = send.call_args.kwargs["body"]["raw"]
                    message = email.message_from_bytes(base64.urlsafe_b64decode(raw))
                    assert message["To"] == f"{admin}@example.org"
                    body, png = message.get_payload()
                    html = body.get_payload(decode=True).decode()
                    assert expected in html and other not in html
                    assert "cid:punch-map@clockinn" in html
                    assert png["Content-ID"] == "<punch-map@clockinn>"
                    assert Image.open(io.BytesIO(png.get_payload(decode=True))).size == (480, 220)
                assert not await process_one(db, mailer)
                assert send.call_count == 2
        finally:
            await db.rollback()
    await engine.dispose()
