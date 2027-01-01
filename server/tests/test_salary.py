from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.payroll import (
    edit_draft_salary, edit_draft_vacation, export_payroll_endpoint, generate_payroll_endpoint,
    update_draft_payment_method,
)
from app.core.database import engine
from app.excel_templates.payroll_report import generate_payroll_excel_report
from app.models.company import Company
from app.models.payroll import PayrollType
from app.models.time_entry import TimeEntry, TimeEntryStatus
from app.models.user import User, UserRole, PayMethod
from app.pdf_templates.payroll_report import generate_payroll_report_pdf
from app.schemas.payroll import (
    DraftDayEdit, DraftPaymentMethod, DraftVacation, PayrollGenerateRequest, SalaryOverride, VacationInput,
)
from app.schemas.user import UserUpdate
from app.services.export_service import payroll_run_to_report_rows
from app.services.payroll_review_service import build_payroll_review_preview
from app.services.payroll_service import (
    generate_payroll_run, get_payroll_run, update_draft_hours, finalize_payroll_run, finalized_vacation_usage,
)
from app.services.user_service import update_employee


@pytest.mark.asyncio
async def test_salary_override_is_run_only_and_cpa_uses_only_check_gross():
    cid, check, cash, hourly = (uuid4() for _ in range(4))
    try:
        async with engine.connect() as conn:
            tx = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                db.add(Company(id=cid, slug=cid.hex, name="Test", settings_json={"timezone": "UTC"}))
                await db.flush()
                admin = User(id=uuid4(), role=UserRole.ADMIN, company_id=cid, name="Admin",
                             email=f"{cid}@example.org", password_hash="unused")
                db.add(admin)
                for uid, method in [(check, "Check"), (cash, "Cash"), (hourly, "Check")]:
                    db.add(User(id=uid, company_id=cid, role=UserRole.MANAGER, name=method,
                                email=f"{uid}@example.org", password_hash="unused", payment_method=method,
                                pay_method=PayMethod.HOURLY if uid == hourly else PayMethod.SALARIED,
                                pay_rate_cents=180000))
                await db.flush()

                def request(uid, previous):
                    return PayrollGenerateRequest(
                        payroll_type="WEEKLY", start_date=date(2024, 1, 1), bypass_schedule=True,
                        salary_overrides={uid: dict(previous_cents=previous, gross_cents=167525)},
                        vacation_by_employee={check: dict(total_minutes=480)},
                        review_hours={check: dict(pay_method="SALARIED", regular_minutes=2400,
                                      overtime_minutes=120, source_regular_minutes=0, source_overtime_minutes=0)},
                    )

                for uid, previous, code in [(check, 170000, 409), (hourly, 180000, 422), (uuid4(), 180000, 409)]:
                    with pytest.raises(HTTPException) as exc:
                        await generate_payroll_endpoint(request(uid, previous), admin, db)
                    assert exc.value.status_code == code
                result = await generate_payroll_endpoint(request(check, 180000), admin, db)
                assert result.total_gross_pay_cents == 347525
                items = {i.employee_id: i for i in result.line_items}
                assert items[check].total_minutes == 2520
                assert items[check].details_json["vacation_pay_cents"] == 0
                assert not items[hourly].included_in_export
                change = SalaryOverride(previous_cents=167525, gross_cents=175050)
                with pytest.raises(HTTPException) as exc:
                    await edit_draft_salary(result.id, items[hourly].id, change, admin, db)
                assert exc.value.status_code == 422
                await edit_draft_salary(result.id, items[check].id, change, admin, db)
                with pytest.raises(HTTPException) as stale:
                    await edit_draft_salary(result.id, items[check].id, change, admin, db)
                assert stale.value.status_code == 409
                run = await get_payroll_run(db, result.id, cid)
                assert run.total_gross_pay_cents == 355050
                assert (await db.get(User, check)).pay_rate_cents == 180000
                line = next(i for i in run.line_items if i.employee_id == check)
                assert line.pay_rate_cents == 180000 and line.regular_pay_cents == line.total_pay_cents == 175050
                response = await export_payroll_endpoint(str(run.id), "cpa", admin, db)
                data = b"".join([chunk async for chunk in response.body_iterator])
                sheet = load_workbook(BytesIO(data), data_only=True).active
                assert [sheet[f"B{i}"].value for i in range(10, 22)] == ["Check"] + [None] * 11
                assert sheet["C10"].value == sheet["I10"].value == sheet["I22"].value == 1750.50
                assert sheet["F22"].value == 0 and sheet["H22"].value == 8
                await update_draft_payment_method(run.id, line.id, DraftPaymentMethod(payment_method="Cash"), admin, db)
                with pytest.raises(HTTPException) as no_checks:
                    await export_payroll_endpoint(str(run.id), "cpa", admin, db)
                assert no_checks.value.status_code == 422
                assert run.total_gross_pay_cents == 355050
                await finalize_payroll_run(db, run.id, cid, admin.id)
                with pytest.raises(HTTPException) as frozen:
                    await edit_draft_salary(run.id, line.id, SalaryOverride(
                        previous_cents=175050, gross_cents=180000), admin, db)
                assert frozen.value.status_code == 409
            await tx.rollback()
    finally:
        await engine.dispose()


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
                report = list(workbook.active.values)
                salary = next(i for i, row in enumerate(report) if row[0] == "Salaried")
                assert "Base salary" in report[salary + 1]
                assert any(row[0] == "Manager" and row[6] == 1700.25 for row in report[salary + 2:])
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
