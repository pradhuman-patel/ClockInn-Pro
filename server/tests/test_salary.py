from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.payroll import edit_draft_vacation, export_payroll_endpoint, update_draft_payment_method
from app.core.database import engine
from app.excel_templates.payroll_report import generate_payroll_excel_report
from app.models.company import Company
from app.models.payroll import PayrollType
from app.models.time_entry import TimeEntry, TimeEntryStatus
from app.models.user import User, UserRole, PayMethod
from app.pdf_templates.payroll_report import generate_payroll_report_pdf
from app.schemas.payroll import DraftDayEdit, DraftPaymentMethod, DraftVacation, VacationInput
from app.schemas.user import UserUpdate
from app.services.export_service import payroll_run_to_report_rows
from app.services.payroll_review_service import build_payroll_review_preview
from app.services.payroll_service import (
    generate_payroll_run, get_payroll_run, update_draft_hours, finalize_payroll_run, finalized_vacation_usage,
)
from app.services.user_service import update_employee


@pytest.mark.asyncio
@pytest.mark.parametrize("period", [PayrollType.WEEKLY, PayrollType.BIWEEKLY])
@pytest.mark.parametrize("shifts", [0, 5])
async def test_fixed_salary_per_period(period, shifts):
    cid, uid = uuid4(), uuid4()
    start = date(2024, 1, 1)
    try:
        async with engine.connect() as conn:
            transaction = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                company = Company(id=cid, slug=cid.hex, name="Test", settings_json={"timezone": "UTC"})
                db.add(company)
                await db.flush()
                employee = User(id=uid, company_id=cid, role=UserRole.MANAGER, name="Manager",
                                email=f"{uid}@example.org", password_hash="unused", pay_rate_cents=2000)
                db.add(employee)
                await db.flush()
                for rate in (None, 0, 10.151):
                    with pytest.raises(HTTPException) as invalid:
                        await update_employee(db, uid, cid, UserUpdate(pay_method="SALARIED", pay_rate=rate))
                    assert invalid.value.status_code == 422
                await update_employee(db, uid, cid, UserUpdate(
                    pay_method="SALARIED", pay_rate=1700.25, payment_method="Cash"))
                assert employee.pay_method == PayMethod.SALARIED
                for day in range(shifts):
                    clock_in = datetime(2024, 1, 1 + day, 8, tzinfo=timezone.utc)
                    db.add(TimeEntry(company_id=cid, employee_id=uid, clock_in_at=clock_in,
                                     clock_out_at=clock_in + timedelta(hours=9), status=TimeEntryStatus.CLOSED))
                await db.flush()
                preview = await build_payroll_review_preview(db, company, period, start, bypass_schedule=True)
                row, = preview["employees"]
                assert row["pay_method"] == "SALARIED" and row["estimated_pay_cents"] == 170025
                run = await generate_payroll_run(db, cid, period, start, uid, bypass_schedule=True,
                                                 vacation_by_employee={uid: VacationInput(total_minutes=480)})
                run = await get_payroll_run(db, run.id, cid)
                line, = run.line_items
                assert run.total_gross_pay_cents == line.regular_pay_cents == line.total_pay_cents == 170025
                assert line.overtime_pay_cents == line.overtime_minutes == 0
                assert line.details_json["vacation_pay_cents"] == 0
                assert line.details_json["payment_method"] == "Cash"
                with pytest.raises(HTTPException):
                    await update_draft_hours(db, cid, uid, run.id, line.id, [
                        DraftDayEdit(day=start, previous_minutes=0, minutes=60)])
                with pytest.raises(HTTPException):
                    await update_draft_payment_method(run.id, line.id, DraftPaymentMethod(
                        payment_method="Cash", cash_overtime_enabled=True), employee, db)
                await update_draft_payment_method(run.id, line.id, DraftPaymentMethod(payment_method="Check"), employee, db)
                await edit_draft_vacation(run.id, line.id, DraftVacation(
                    total_minutes=600, previous_minutes=480, previous_days={}), employee, db)
                assert line.details_json["payment_method"] == "Check"
                assert run.total_gross_pay_cents == line.total_pay_cents == 170025
                rows = payroll_run_to_report_rows(run)
                args = ("Test", period.value, start, run.period_end_date, datetime.now(timezone.utc), "Admin", "DRAFT", rows)
                assert generate_payroll_report_pdf(*args).startswith(b"%PDF")
                workbook = load_workbook(generate_payroll_excel_report(*args))
                assert any(row[0] == "Manager" and "Salary" in row and 1700.25 in row for row in workbook.active.values)
                await finalize_payroll_run(db, run.id, cid, uid)
                assert (await finalized_vacation_usage(db, cid, [uid], start, run.period_end_date))[uid]["2024"] == 600
                with pytest.raises(HTTPException):
                    await update_employee(db, uid, cid, UserUpdate(pay_method="HOURLY"))
                await update_employee(db, uid, cid, UserUpdate(pay_method="HOURLY", pay_rate=21))
                await db.refresh(line)
                assert line.total_pay_cents == 170025 and line.details_json["pay_method"] == "SALARIED"
                with pytest.raises(HTTPException) as denied:
                    await export_payroll_endpoint(str(run.id), "cpa", SimpleNamespace(company_id=uuid4()), db)
                assert denied.value.status_code == 404
                for kind in ("cpa", "xlsx", "pdf"):
                    response = await export_payroll_endpoint(str(run.id), kind, employee, db)
                    data = b"".join([chunk async for chunk in response.body_iterator])
                    if kind == "pdf":
                        assert data.startswith(b"%PDF")
                    else:
                        report = load_workbook(BytesIO(data), data_only=True).active
                        assert report["I22" if kind == "cpa" else "G9"].value == 1700.25
            await transaction.rollback()
    finally:
        await engine.dispose()
