from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from uuid import uuid4

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.payroll import (
    edit_draft_hours, export_payroll_endpoint, generate_payroll_endpoint, update_draft_payment_method,
)
from app.core.database import engine
from app.models.company import Company
from app.models.payroll import PayrollLineItem, PayrollRun
from app.models.time_entry import TimeEntry, TimeEntryStatus
from app.models.user import User, UserRole
from app.schemas.payroll import DraftHoursUpdate, DraftPaymentMethod, PayrollGenerateRequest


@pytest.mark.asyncio
async def test_manual_review_hours_preserve_punches_and_survive_method_changes():
    cid, uid, aid = uuid4(), uuid4(), uuid4()
    try:
        async with engine.connect() as conn:
            tx = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                db.add(Company(id=cid, name="Demo", slug=cid.hex, settings_json={"timezone": "UTC"}))
                await db.flush()
                admin = User(id=aid, company_id=cid, name="Admin", role=UserRole.ADMIN,
                             email=f"{aid}@example.org", password_hash="unused")
                db.add_all([admin, User(id=uid, company_id=cid, name="Employee", role=UserRole.FRONTDESK,
                                        email=f"{uid}@example.org", password_hash="unused",
                                        pay_rate_cents=2000, payment_method="Cash")])
                await db.flush()
                begin = datetime(2024, 1, 1, 8, tzinfo=timezone.utc)
                shift = TimeEntry(company_id=cid, employee_id=uid, clock_in_at=begin,
                                  clock_out_at=begin + timedelta(hours=8), status=TimeEntryStatus.CLOSED)
                db.add(shift)
                await db.flush()

                def request(regular=2250, source=480):
                    return PayrollGenerateRequest(
                        payroll_type="WEEKLY", start_date=date(2024, 1, 1), bypass_schedule=True,
                        review_hours={uid: dict(regular_minutes=regular, overtime_minutes=135,
                                                source_regular_minutes=source, source_overtime_minutes=0)},
                        vacation_by_employee={uid: dict(total_minutes=480)},
                    )

                with pytest.raises(HTTPException) as invalid:
                    await generate_payroll_endpoint(request(regular=168 * 60), admin, db)
                assert invalid.value.status_code == 422
                with pytest.raises(HTTPException) as stale:
                    async with db.begin_nested():
                        await generate_payroll_endpoint(request(source=420), admin, db)
                assert stale.value.status_code == 409
                result = await generate_payroll_endpoint(request(), admin, db)
                line = await db.get(PayrollLineItem, result.line_items[0].id)
                run = await db.get(PayrollRun, result.id)
                assert (line.regular_minutes, line.overtime_minutes, line.total_minutes) == (2250, 135, 2385)
                assert (line.regular_pay_cents, line.overtime_pay_cents) == (75000, 6750)
                assert line.total_pay_cents == run.total_gross_pay_cents == 97750
                assert line.details_json["days"] == {"2024-01-01": 480}
                assert line.details_json["review_hours"]["source_regular_minutes"] == 480
                await update_draft_payment_method(run.id, line.id, DraftPaymentMethod(payment_method="Check"), admin, db)
                assert line.total_pay_cents == 97750
                assert line.details_json["payment_method"] == "Check"
                async def download(kind):
                    response = await export_payroll_endpoint(str(run.id), kind, admin, db)
                    return b"".join([chunk async for chunk in response.body_iterator])

                assert (await download("pdf")).startswith(b"%PDF")
                report = load_workbook(BytesIO(await download("xlsx")), data_only=True)
                assert report.active["G9"].value == 977.50
                assert report["Daily Hours"]["C5"].value == 2385
                cpa = load_workbook(BytesIO(await download("cpa")), data_only=True).active
                assert (cpa["D10"].value, cpa["F10"].value, cpa["H10"].value, cpa["I22"].value) == (37.5, 2.25, 8, 977.50)
                await edit_draft_hours(run.id, line.id, DraftHoursUpdate(changes=[], replace_review_hours=True), admin, db)
                assert "review_hours" not in line.details_json
                assert (line.regular_minutes, line.overtime_minutes, line.total_pay_cents) == (480, 0, 32000)
                assert run.total_gross_pay_cents == 32000
                await db.refresh(shift)
                assert shift.clock_in_at == begin and shift.clock_out_at == begin + timedelta(hours=8)
            await tx.rollback()
    finally:
        await engine.dispose()
