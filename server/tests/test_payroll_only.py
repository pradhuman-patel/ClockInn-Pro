from datetime import date
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.users import create_employee_endpoint, list_employees_endpoint
from app.core.database import engine
from app.excel_templates.cpa_payroll import generate_cpa_workbook
from app.models.company import Company
from app.models.payroll import PayrollType
from app.models.user import User, UserRole
from app.schemas.payroll import ReviewHours
from app.schemas.shift import ShiftCreate
from app.schemas.user import UserCreate, UserUpdate
from app.services.effective_permission_service import get_effective_feature_permissions
from app.services.email_service import email_service
from app.services.housekeeping_service import list_housekeepers
from app.services.payroll_review_service import build_payroll_review_preview
from app.services.payroll_service import generate_payroll_run, get_payroll_run
from app.services.shift_service import create_shift
from app.services.time_entry_service import punch
from app.services.user_service import (
    delete_employee, get_user_by_id_any, list_employee_user_responses, reset_password,
    resend_password_setup_as_admin, update_employee,
)


@pytest.mark.parametrize("fields", [
    {}, {"payroll_only": True, "email": "person@example.org"},
    {"payroll_only": True, "pin": "1234"}, {"payroll_only": True, "password": "unused-password"},
    {"payroll_only": True, "role": "ADMIN"}, {"payroll_only": True, "role": "DEVELOPER"},
])
def test_employee_requires_email_or_no_credentials(fields):
    with pytest.raises(ValidationError):
        UserCreate(name="Employee", **fields)


@pytest.mark.asyncio
async def test_payroll_only_records_and_account_invites(monkeypatch):
    invite = AsyncMock(return_value=True)
    monkeypatch.setattr(email_service, "send_password_setup_email", invite)
    cid, start = uuid4(), date(2024, 1, 1)
    try:
        async with engine.connect() as conn:
            tx = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                company = Company(id=cid, slug=cid.hex, name="Test", settings_json={"timezone": "UTC"})
                db.add(company)
                await db.flush()
                admin = User(id=uuid4(), company_id=cid, email=f"{cid}@example.org", name="Admin",
                             role=UserRole.ADMIN, password_hash="unused")
                db.add(admin)
                await db.flush()
                fixed = await create_employee_endpoint(UserCreate(
                    name="Fixed", payroll_only=True, pay_method="SALARIED", pay_rate=1800,
                    payment_method="Check", role="HOUSEKEEPING"), admin, cid, db)
                hourly = await create_employee_endpoint(UserCreate(
                    name="Hourly", payroll_only=True, pay_rate=15, payment_method="Cash"), admin, cid, db)
                assert fixed.payroll_only and fixed.email is None and not fixed.has_pin
                row = await db.get(User, fixed.id)
                assert row.password_hash is row.password_setup_token_hash is row.pin_hash is None
                assert not await get_effective_feature_permissions(db, row)
                assert await get_user_by_id_any(db, fixed.id) is None
                directory = await list_employees_endpoint(0, 100, admin, cid, db)
                assert {u.id for u in directory if u.payroll_only} == {fixed.id, hourly.id}
                assert not await list_housekeepers(db, cid)
                assert [u.id for u in await list_employee_user_responses(db, cid)] == [admin.id]
                for action, code in [
                    (update_employee(db, fixed.id, cid, UserUpdate(pin="1234")), 422),
                    (update_employee(db, fixed.id, cid, UserUpdate(role="ADMIN")), 422),
                    (resend_password_setup_as_admin(db, fixed.id, cid, admin.id), 409),
                    (reset_password(db, fixed.id, cid, "Temporary!12345"), 409),
                    (punch(db, cid, fixed.id, None, "1234", skip_pin_verification=True), 401),
                    (create_shift(db, cid, ShiftCreate(employee_id=fixed.id, shift_date=start,
                                                       start_time="09:00", end_time="17:00")), 404),
                ]:
                    with pytest.raises(HTTPException) as denied:
                        await action
                    assert denied.value.status_code == code
                await update_employee(db, hourly.id, cid, UserUpdate(pay_rate=20))
                preview = await build_payroll_review_preview(db, company, PayrollType.WEEKLY, start, bypass_schedule=True)
                assert [(e["employee_name"], e["estimated_pay_cents"]) for e in preview["employees"]] == [
                    ("Fixed", 180000), ("Hourly", 0)]
                draft = await generate_payroll_run(db, cid, PayrollType.WEEKLY, start, admin.id,
                    bypass_schedule=True, review_hours={hourly.id: ReviewHours(
                        regular_minutes=480, overtime_minutes=0, source_regular_minutes=0, source_overtime_minutes=0)})
                run = await get_payroll_run(db, draft.id, cid)
                assert run.total_gross_pay_cents == 196000
                sheet = load_workbook(generate_cpa_workbook(run), data_only=True).active
                assert sheet["B10"].value == "Fixed" and sheet["I22"].value == 1800
                with pytest.raises(HTTPException) as protected:
                    await delete_employee(db, fixed.id, cid)
                assert protected.value.status_code == 409
                invite.assert_not_awaited()
                account = await create_employee_endpoint(UserCreate(
                    name="Account", email=f"{uuid4()}@example.org"), admin, cid, db)
                assert not account.payroll_only
                invite.assert_awaited_once()
                from app.api.v1.endpoints.auth import get_password_setup_info, set_password_endpoint
                from app.schemas.auth import SetPasswordRequest
                from app.core.security import verify_password
                from urllib.parse import parse_qs, urlsplit

                link = urlsplit(invite.await_args.args[2])
                assert not link.query
                token = parse_qs(link.fragment)["token"][0]
                assert (await get_password_setup_info(token, db))["email"] == account.email
                setup = SetPasswordRequest(token=token, password="Temporary!2468")
                await set_password_endpoint(setup, db)
                row = await db.get(User, account.id)
                assert verify_password(setup.password, row.password_hash)
                assert row.password_setup_token_hash is row.password_setup_expires_at is None
                with pytest.raises(HTTPException) as used:
                    await get_password_setup_info(token, db)
                assert used.value.status_code == 400
                with pytest.raises(HTTPException) as duplicate:
                    await set_password_endpoint(setup, db)
                assert duplicate.value.status_code == 400
            await tx.rollback()
    finally:
        await engine.dispose()
