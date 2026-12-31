from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app.models.time_entry import TimeEntryStatus
from app.services.payroll_service import compute_weekly_overtime_blocks, get_company_settings
from app.schemas.time_entry import TimeEntryPunchByPin

UTC = timezone.utc
MON = date(2026, 12, 28)
SETTINGS = get_company_settings(SimpleNamespace(settings_json={"timezone": "UTC", "payroll_week_start_day": 0}))


def entry(start, hours, breaks=0):
    return SimpleNamespace(id=1, clock_in_at=start, clock_out_at=start + timedelta(hours=hours),
                           break_minutes=breaks, status=TimeEntryStatus.CLOSED)


def test_pay_period_boundary():
    shift = entry(datetime(2026, 12, 27, 22, tzinfo=UTC), 8)
    for monday, expected in [(MON - timedelta(days=7), 120), (MON, 360)]:
        result = compute_weekly_overtime_blocks([shift], monday, monday + timedelta(days=6), SETTINGS)
        assert result[:2] == (expected, 0)


@pytest.mark.parametrize("policy", ["none", "5", "6", "10", "15", "30"])
def test_minutes_conserved(policy):
    shift = entry(datetime(2026, 12, 27, 22, tzinfo=UTC), 8, 31)
    settings = {**SETTINGS, "rounding_policy": policy}
    sun = MON - timedelta(days=1)
    first = compute_weekly_overtime_blocks([shift], sun, sun, settings)
    second = compute_weekly_overtime_blocks([shift], MON, MON, settings)
    both = compute_weekly_overtime_blocks([shift], sun, MON, settings)
    assert first[0] + second[0] == both[0]
    assert len(both[2]["time_entry_ids"]) == 1
    assert both[0] == (449 if policy == "none" else 450)


def test_week_boundary_overtime_and_override():
    shift = entry(datetime(2026, 12, 27, 22, tzinfo=UTC), 8)
    prior = entry(datetime(2026, 12, 27, 14, tzinfo=UTC), 8)
    prior.id = 2
    settings = {**SETTINGS, "overtime_threshold_hours_per_week": 8}
    both = compute_weekly_overtime_blocks([prior, shift], MON - timedelta(days=1), MON, settings)
    assert both[:2] == (840, 120)
    assert compute_weekly_overtime_blocks([shift], MON, MON, settings, {"1": 330})[:2] == (330, 0)


@pytest.mark.parametrize("month,day,utc_hour,hours", [(3, 8, 8, 23), (11, 1, 7, 25)])
def test_dst_local_midnight(month, day, utc_hour, hours):
    start = datetime(2026, month, day, utc_hour, tzinfo=UTC)
    shift = entry(start, 26)
    settings = {**SETTINGS, "timezone": "America/Los_Angeles"}
    assert compute_weekly_overtime_blocks([shift], start.date(), start.date(), settings)[0] == hours * 60


def test_pin_gps():
    assert TimeEntryPunchByPin(pin="1234", latitude="0", longitude="-120", accuracy=8).accuracy == 8
    with pytest.raises(ValueError):
        TimeEntryPunchByPin(pin="1234", latitude="nan")


def test_overnight_conflict_and_auto_clock_out():
    from datetime import time
    import pytz
    from app.services.shift_service import check_shift_overlap
    from app.services.auto_clock_out_service import find_matching_shift

    sunday = MON - timedelta(days=1)
    assert check_shift_overlap(sunday, time(22), time(6), MON, time(5), time(9))
    assert check_shift_overlap(MON, time(5), time(9), sunday, time(22), time(6))
    assert not check_shift_overlap(sunday, time(22), time(6), MON, time(6), time(9))
    shift = SimpleNamespace(shift_date=sunday, start_time=time(22), end_time=time(6))
    matched = find_matching_shift([shift], datetime(2026, 12, 27, 22, tzinfo=UTC), pytz.UTC)
    assert matched[2] == datetime(2026, 12, 28, 6, tzinfo=UTC)


def test_cash_drawer_drop():
    from app.services.cash_drawer_service import expected_balance_cents
    drawer = SimpleNamespace(current_cash_cents=37500, drop_amount_cents=7500)
    assert expected_balance_cents(drawer) == 30000
    assert expected_balance_cents(drawer, current_cash_cents=10000, drop_amount_cents=0) == 10000


async def test_invalid_leave_range():
    from fastapi import HTTPException
    from app.services.leave_service import create_leave_request
    with pytest.raises(HTTPException) as error:
        await create_leave_request(None, None, None, SimpleNamespace(start_date=MON, end_date=MON - timedelta(days=1)))
    assert error.value.status_code == 400


def test_partial_workweek_counts_prior_hours_only_toward_threshold():
    friday = MON + timedelta(days=4)
    shift = entry(datetime(2027, 1, 1, 8, tzinfo=UTC), 8)
    regular, overtime, *_ = compute_weekly_overtime_blocks(
        [shift], friday, friday, SETTINGS, prior_week_minutes=38 * 60
    )
    assert (regular, overtime) == (120, 360)


@pytest.mark.asyncio
async def test_missing_rates_keep_hourly_and_room_employees_in_review_and_draft():
    from uuid import uuid4
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession
    from app.core.database import engine
    from app.models.company import Company
    from app.models.payroll import PayrollLineItem, PayrollType
    from app.models.user import PayMethod, User, UserRole
    from app.services.payroll_review_service import build_payroll_review_preview
    from app.services.payroll_service import generate_payroll_run

    try:
        async with engine.connect() as conn:
            transaction = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint") as db:
                cid = uuid4()
                company = Company(id=cid, slug=cid.hex, name="Rate test", settings_json={"timezone": "UTC"})
                db.add(company)
                await db.flush()
                ids = [uuid4() for _ in range(3)]
                for index, uid in enumerate(ids):
                    db.add(User(id=uid, company_id=cid, email=f"{uid}@example.org", name=str(index),
                                password_hash="unused", role=UserRole.HOUSEKEEPING,
                                pay_method=PayMethod.PER_ROOM if index else PayMethod.HOURLY,
                                payment_method=["Check", "Direct Deposit", "Cash"][index],
                                pay_rate_cents=0, pay_rate=12 if index == 2 else None))
                await db.flush()
                preview = await build_payroll_review_preview(db, company, PayrollType.WEEKLY, MON, bypass_schedule=True)
                assert [e["payment_method"] for e in preview["employees"]] == ["Check", "Direct Deposit", "Cash"]
                assert [e["pay_rate_cents"] for e in preview["employees"]] == [0, 0, 1200]
                run = await generate_payroll_run(db, cid, PayrollType.WEEKLY, MON, ids[0],
                    bypass_schedule=True, room_count_overrides={str(uid): 2 for uid in ids[1:]})
                items = await db.scalars(select(PayrollLineItem).where(PayrollLineItem.payroll_run_id == run.id))
                items = list(items)
                assert {i.employee_id: i.total_pay_cents for i in items} == {ids[0]: 0, ids[1]: 0, ids[2]: 2400}
                assert run.total_gross_pay_cents == 2400
                from app.api.v1.endpoints.payroll import record_cash_payment
                from app.models.audit_log import AuditLog
                from app.models.payroll import PayrollStatus
                from fastapi import HTTPException
                by_user = {i.employee_id: i for i in items}
                check_id = by_user[ids[0]].id
                assert [by_user[u].details_json["payment_method"] for u in ids] == ["Check", "Direct Deposit", "Cash"]
                actor = await db.get(User, ids[0])
                cash_id = by_user[ids[2]].id
                run_id = run.id
                with pytest.raises(HTTPException) as denied:
                    await record_cash_payment(run_id, cash_id, actor, db)
                assert denied.value.status_code == 409
                from app.api.v1.endpoints.payroll import update_draft_payment_method
                from app.schemas.payroll import DraftPaymentMethod
                change = DraftPaymentMethod(payment_method="Check")
                with pytest.raises(HTTPException) as foreign:
                    await update_draft_payment_method(run_id, cash_id, change, SimpleNamespace(company_id=uuid4()), db)
                assert foreign.value.status_code == 404
                for method in ("Check", None, "Direct Deposit", "Cash"):
                    await update_draft_payment_method(run_id, cash_id, DraftPaymentMethod(payment_method=method), actor, db)
                    await db.refresh(actor)
                    await db.refresh(run)
                    await db.refresh(by_user[ids[2]])
                    line = by_user[ids[2]]
                    assert line.details_json["payment_method"] == method
                    assert line.details_json["rooms_cleaned"] == 2
                    assert line.total_pay_cents == run.total_gross_pay_cents == 2400
                    assert (await db.get(User, ids[2])).payment_method == "Cash"
                from app.api.v1.endpoints.payroll import edit_draft_vacation, vacation_usage
                from app.schemas.payroll import DraftVacation
                leave = {MON + timedelta(days=i): 660 for i in range(4)}
                assert (await vacation_usage(run_id, cash_id, actor, db))["annual_hours"] is None
                with pytest.raises(HTTPException) as missing:
                    await edit_draft_vacation(run_id, cash_id, DraftVacation(days=leave, previous_days={}), actor, db)
                assert missing.value.status_code == 422
                await edit_draft_vacation(run_id, cash_id, DraftVacation(
                    days=leave, previous_days={}, hourly_rate_cents=1500), actor, db)
                await db.refresh(actor)
                await db.refresh(run)
                assert run.total_gross_pay_cents == 68400
                run.status = PayrollStatus.FINALIZED
                await db.flush()
                with pytest.raises(HTTPException):
                    await record_cash_payment(run_id, check_id, actor, db)
                with pytest.raises(HTTPException) as locked:
                    await update_draft_payment_method(run_id, cash_id, change, actor, db)
                assert locked.value.status_code == 409
                payment = await record_cash_payment(run_id, cash_id, actor, db)
                assert payment["amount_cents"] == 68400
                await db.refresh(actor)
                assert (await vacation_usage(run_id, cash_id, actor, db))["used_minutes"] == {}
                await db.refresh(actor)
                assert await record_cash_payment(run_id, cash_id, actor, db) == payment
                logs = await db.scalars(select(AuditLog).where(AuditLog.entity_id == cash_id))
                actions = [log.action for log in logs]
                assert actions.count("CASH_PAYMENT_RECORDED") == 1
                assert actions.count("DRAFT_PAYMENT_METHOD_CHANGED") == 4
            await transaction.rollback()
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("tracking", [False, True])
@pytest.mark.parametrize("period_total", [False, True])
async def test_draft_daily_hours_recalculate_weekly_pay_without_editing_punches(tracking, period_total):
    from uuid import uuid4
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession
    from fastapi import HTTPException
    from app.core.database import engine
    from app.models.company import Company
    from app.models.payroll import PayrollLineItem, PayrollType, PayrollStatus
    from app.models.time_entry import TimeEntry
    from app.models.user import User, UserRole
    from app.schemas.payroll import DraftDayEdit
    from app.services.payroll_service import generate_payroll_run, update_draft_hours

    cid, uid = uuid4(), uuid4()
    start = datetime(2026, 12, 28, 9, tzinfo=UTC)
    try:
        async with engine.connect() as conn:
            transaction = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                db.add(Company(id=cid, slug=cid.hex, name="Hours test", settings_json={"timezone": "UTC", "fixed_vacation_allowance": tracking}))
                await db.flush()
                db.add(User(id=uid, company_id=cid, email=f"{uid}@example.org", name="Test",
                            password_hash="unused", role=UserRole.FRONTDESK, payment_method="Check",
                            pay_rate_cents=2000))
                await db.flush()
                punch = TimeEntry(company_id=cid, employee_id=uid, clock_in_at=start,
                                  clock_out_at=start + timedelta(hours=8), status=TimeEntryStatus.CLOSED)
                db.add(punch)
                await db.flush()
                run = await generate_payroll_run(db, cid, PayrollType.BIWEEKLY, MON, uid, bypass_schedule=True)
                line = await db.scalar(select(PayrollLineItem).where(PayrollLineItem.payroll_run_id == run.id))
                changes = [DraftDayEdit(day=MON + timedelta(days=i), previous_minutes=480 if i == 0 else 0,
                                        minutes=600 if i == 0 else 480) for i in (0, 1, 2, 3, 4, 7)]
                args = (db, cid, uid, run.id, line.id)
                await update_draft_hours(*args, changes)
                await db.refresh(run)
                await db.refresh(line)
                await db.refresh(punch)
                assert (punch.clock_in_at, punch.clock_out_at) == (start, start + timedelta(hours=8))
                assert (run.total_regular_hours, run.total_overtime_hours) == (48, 2)
                assert line.total_pay_cents == run.total_gross_pay_cents == 102000
                assert line.details_json["payment_method"] == "Check"
                from app.api.v1.endpoints.payroll import update_draft_payment_method
                from app.schemas.payroll import DraftPaymentMethod
                actor = await db.get(User, uid)
                for method in ("Direct Deposit", "Cash"):
                    await update_draft_payment_method(run.id, line.id, DraftPaymentMethod(payment_method=method), actor, db)
                    await db.refresh(line)
                    assert line.details_json["payment_method"] == method
                    if method == "Cash":
                        assert (line.regular_minutes, line.overtime_minutes) == (3000, 0)
                        assert line.total_pay_cents == run.total_gross_pay_cents == 100000
                        await update_draft_payment_method(run.id, line.id, DraftPaymentMethod(
                            payment_method="Cash", cash_overtime_enabled=True), actor, db)
                    assert line.total_pay_cents == run.total_gross_pay_cents == 102000
                    assert (line.regular_minutes, line.overtime_minutes) == (2880, 120)
                await db.refresh(actor)
                assert actor.payment_method == "Check"
                with pytest.raises(HTTPException) as stale:
                    await update_draft_hours(*args, changes)
                assert stale.value.status_code == 409
                from app.api.v1.endpoints.payroll import edit_draft_vacation, vacation_usage
                from app.schemas.payroll import DraftVacation
                vacation = DraftVacation(days={MON + timedelta(days=i): 480 for i in range(6)}, previous_days={})
                await edit_draft_vacation(run.id, line.id, vacation, actor, db)
                assert run.total_gross_pay_cents == 198000
                assert run.total_overtime_hours == 2
                assert line.details_json["vacation_pay_cents"] == 96000
                usage = await vacation_usage(run.id, line.id, actor, db)
                assert usage["annual_hours"] == (40 if tracking else None)
                assert usage["used_minutes"] == ({"2026": 0, "2027": 0} if tracking else {})
                # Replace, clear, then re-enter leave without double counting.
                for minutes, gross in [(480, 118000), (0, 102000), (2880, 198000)]:
                    revised = {MON: minutes} if minutes == 480 else (vacation.days if minutes else {})
                    payload = {"total_minutes": minutes, "previous_minutes": line.details_json["vacation_minutes"]} if period_total else {"days": revised}
                    change = DraftVacation(**payload, previous_days=line.details_json["vacation_days"],
                                           previous_rate_cents=line.details_json["vacation_rate_cents"])
                    await edit_draft_vacation(run.id, line.id, change, actor, db)
                    await db.refresh(run)
                    await db.refresh(line)
                    assert line.total_pay_cents == run.total_gross_pay_cents == gross
                    assert line.details_json["vacation_minutes"] == minutes
                    assert (run.total_regular_hours, run.total_overtime_hours) == (48, 2)
                if period_total:
                    assert line.details_json["vacation_days"] == {}
                    with pytest.raises(HTTPException) as stale:
                        await edit_draft_vacation(run.id, line.id, DraftVacation(
                            total_minutes=0, previous_days={}, previous_minutes=480, previous_rate_cents=2000
                        ), actor, db)
                    assert stale.value.status_code == 409
                reset = [DraftDayEdit(day=MON, previous_minutes=600, minutes=480)]
                await update_draft_hours(*args, reset)
                assert run.total_overtime_hours == 0 and run.total_gross_pay_cents == 192000
                run.status = PayrollStatus.FINALIZED
                await db.flush()
                with pytest.raises(HTTPException) as locked:
                    await update_draft_hours(*args, [changes[0]])
                assert locked.value.status_code == 409
                await db.refresh(line)
                await db.refresh(punch)
                assert line.details_json["payment_method"] == "Cash"
                assert line.total_pay_cents == 192000
                with pytest.raises(HTTPException) as locked:
                    await edit_draft_vacation(run.id, line.id, vacation, actor, db)
                assert locked.value.status_code == 409
                usage = await vacation_usage(run.id, line.id, actor, db)
                expected = {"2026": 0, "2027": 2880} if period_total else {"2026": 1920, "2027": 960}
                assert usage["used_minutes"] == (expected if tracking else {})
                run.status = PayrollStatus.VOID
                await db.flush()
                assert not any((await vacation_usage(run.id, line.id, actor, db))["used_minutes"].values())
                assert (punch.clock_in_at, punch.clock_out_at) == (start, start + timedelta(hours=8))
            await transaction.rollback()
    finally:
        await engine.dispose()


def test_vacation_report_exports():
    from openpyxl import load_workbook
    from app.services.export_service import payroll_run_to_report_rows
    from app.pdf_templates.payroll_report import generate_payroll_report_pdf
    from app.excel_templates.payroll_report import generate_payroll_excel_report
    line = SimpleNamespace(employee=SimpleNamespace(name="Example"), regular_minutes=60,
                           overtime_minutes=0, total_minutes=60, pay_rate_cents=2000,
                           regular_pay_cents=2000, overtime_pay_cents=0, total_pay_cents=18000,
                           exceptions_count=0, details_json={"vacation_minutes": 480,
                           "vacation_pay_cents": 16000, "vacation_rate_cents": 2000})
    rows = payroll_run_to_report_rows(SimpleNamespace(line_items=[line]))
    args = ("Company", "WEEKLY", MON, MON + timedelta(days=6), datetime.now(UTC), "Admin", "DRAFT", rows)
    assert generate_payroll_report_pdf(*args).startswith(b"%PDF")
    workbook = load_workbook(generate_payroll_excel_report(*args))
    assert list(workbook["Vacation"].values)[1] == ("Example", 8, 20, 160)


@pytest.mark.asyncio
@pytest.mark.parametrize("tracking", [False, True])
@pytest.mark.parametrize("worked, cash", [(False, False), (True, False), (True, True)])
@pytest.mark.parametrize("period_total", [False, True])
async def test_generate_with_review_vacation(tracking, worked, cash, period_total):
    from uuid import uuid4
    from fastapi import HTTPException
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession
    from app.api.v1.endpoints.payroll import generate_payroll_endpoint, edit_draft_vacation
    from app.core.database import engine
    from app.models.company import Company
    from app.models.payroll import PayrollRun, PayrollType
    from app.models.time_entry import TimeEntry
    from app.models.user import PayMethod, User, UserRole
    from app.schemas.payroll import DraftVacation, PayrollGenerateRequest
    from app.services.payroll_review_service import build_payroll_review_preview

    cid, admin, hourly, rooms = [uuid4() for _ in range(4)]
    start = date(2024, 1, 1)
    try:
        async with engine.connect() as conn:
            tx = await conn.begin()
            async with AsyncSession(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                company = Company(id=cid, slug=cid.hex, name="Vacation test",
                                  settings_json={"timezone": "UTC", "fixed_vacation_allowance": tracking})
                db.add(company)
                await db.flush()
                for uid, role in [(admin, UserRole.ADMIN), (hourly, UserRole.FRONTDESK), (rooms, UserRole.HOUSEKEEPING)]:
                    db.add(User(id=uid, company_id=cid, email=f"{uid}@example.org", name=role.value,
                                password_hash="unused", role=role, pay_rate_cents=1200 if uid == rooms else 2000,
                                payment_method="Cash" if uid == rooms or cash else "Direct Deposit",
                                pay_method=PayMethod.PER_ROOM if uid == rooms else PayMethod.HOURLY))
                await db.flush()
                shifts = []
                if worked:
                    for day in range(2, 7):
                        begin = datetime(2024, 1, day, 8, tzinfo=UTC)
                        shifts.append((begin, begin + timedelta(hours=9)))
                        db.add(TimeEntry(company_id=cid, employee_id=hourly, clock_in_at=begin,
                                         clock_out_at=shifts[-1][1], status=TimeEntryStatus.CLOSED))
                    await db.flush()
                actor = await db.get(User, admin)
                preview = await build_payroll_review_preview(db, company, PayrollType.WEEKLY, start, bypass_schedule=True)
                assert len(preview["employees"]) == 2
                for employee in preview["employees"]:
                    assert employee["vacation_usage"] == ({"2024": 0} if tracking else None)
                    if employee["pay_method"] == "HOURLY":
                        assert employee["estimated_pay_cents"] == (0 if not worked else 90000 if cash else 95000)
                    if cash and employee["pay_method"] == "HOURLY":
                        assert (employee["regular_minutes"], employee["overtime_minutes"]) == (2700, 0)

                if worked:
                    from app.api.v1.endpoints.payroll import recalculate_payroll_review
                    from app.schemas.payroll import PayrollReviewRequest

                    row = next(e for e in preview["employees"] if e["pay_method"] == "HOURLY")
                    edited = await recalculate_payroll_review(PayrollReviewRequest(
                        payroll_type=PayrollType.WEEKLY, start_date=start, bypass_schedule=True,
                        entry_hour_overrides={row["entries"][0]["id"]: 6.5},
                    ), actor, db)
                    changed = next(e for e in edited["employees"] if e["pay_method"] == "HOURLY")
                    assert changed["entries"][0]["minutes"] == 390
                    assert changed["regular_minutes"] == (2550 if cash else 2400)
                    assert changed["overtime_minutes"] == (0 if cash else 150)
                    assert changed["estimated_pay_cents"] == (85000 if cash else 87500)
                    assert not await db.scalar(select(PayrollRun.id).where(PayrollRun.company_id == cid))

                def request(leave):
                    return PayrollGenerateRequest.model_validate({
                        "payroll_type": "WEEKLY", "start_date": start.isoformat(), "bypass_schedule": True,
                        "vacation_by_employee": leave, "room_count_overrides": {str(rooms): 2},
                    })

                for invalid in [
                    {str(hourly): {"total_minutes": 7 * 1440 + 1}},
                    {str(rooms): {"total_minutes": 90}},
                    {str(hourly): {"days": {"2024-01-08": 30}}},
                    {str(rooms): {"days": {"2024-01-01": 30}}},
                    {str(uuid4()): {"days": {"2024-01-01": 60}}},
                ]:
                    with pytest.raises(HTTPException) as rejected:
                        await generate_payroll_endpoint(request(invalid), actor, db)
                    assert rejected.value.status_code in (409, 422)
                assert not await db.scalar(select(PayrollRun.id).where(PayrollRun.company_id == cid))
                def leave(day, minutes, rate):
                    entry = {"total_minutes": minutes} if period_total else {"days": {day: minutes}}
                    return {**entry, "hourly_rate_cents": rate}

                result = await generate_payroll_endpoint(request({
                    str(hourly): leave("2024-01-01", 480, 2000),
                    str(rooms): leave("2024-01-03", 90, 1500),
                }), actor, db)
                lines = {line.employee_id: line for line in result.line_items}
                wages = 90000 if cash else 95000 if worked else 0
                assert result.total_regular_hours == (45 if cash else 40 if worked else 0)
                assert result.total_overtime_hours == (5 if worked and not cash else 0)
                assert result.total_rooms_cleaned == 2
                assert sum(row.details_json["vacation_pay_cents"] for row in lines.values()) == 18250
                by_method = {}
                for row in lines.values():
                    method = row.details_json["payment_method"]
                    by_method[method] = by_method.get(method, 0) + row.total_pay_cents
                assert by_method == ({"Cash": 110650} if cash else {"Cash": 4650, "Direct Deposit": wages + 16000})
                assert sum(by_method.values()) == result.total_gross_pay_cents
                from app.api.v1.endpoints.payroll import list_payroll_runs_endpoint
                summary, = await list_payroll_runs_endpoint(None, None, None, None, 0, 100, actor, db)
                assert summary.payment_totals_cents == by_method
                assert summary.total_gross_pay_cents == sum(by_method.values())
                assert summary.employee_count == 2 and summary.total_rooms_cleaned == 2
                assert lines[rooms].total_pay_cents == 2400 + 2250
                assert lines[rooms].details_json["vacation_minutes"] == 90
                assert result.total_gross_pay_cents == wages + 20650
                await edit_draft_vacation(result.id, lines[hourly].id, DraftVacation(
                    total_minutes=240, previous_minutes=480,
                    previous_days={} if period_total else {start: 480}, previous_rate_cents=2000
                ), actor, db)
                assert (await db.get(PayrollRun, result.id)).total_gross_pay_cents == wages + 12650
                if cash:
                    from app.api.v1.endpoints.payroll import update_draft_payment_method
                    from app.schemas.payroll import DraftPaymentMethod, DraftDayEdit
                    from app.services.payroll_service import finalize_payroll_run, update_draft_hours
                    from app.models.payroll import PayrollLineItem

                    item_id = lines[hourly].id
                    run = await db.get(PayrollRun, result.id)
                    item = await db.get(PayrollLineItem, item_id)
                    assert item.details_json["cash_overtime_enabled"] is False
                    assert item.details_json["cash_straight_minutes"] == 300
                    for enabled in (True, False, True):
                        change = DraftPaymentMethod(payment_method="Cash", cash_overtime_enabled=enabled)
                        await update_draft_payment_method(result.id, item_id, change, actor, db)
                        await db.refresh(item)
                        await db.refresh(run)
                        assert item.details_json["cash_overtime_enabled"] is enabled
                        assert item.details_json["cash_straight_minutes"] == (0 if enabled else 300)
                        assert item.details_json["vacation_pay_cents"] == 8000
                        assert item.total_pay_cents == (103000 if enabled else 98000)
                        assert (run.total_regular_hours, run.total_overtime_hours, run.total_gross_pay_cents) == (
                            (40, 5, 107650) if enabled else (45, 0, 102650)
                        )
                    for method in ("Check", "Cash"):
                        await update_draft_payment_method(result.id, item_id, DraftPaymentMethod(payment_method=method), actor, db)
                        assert run.total_gross_pay_cents == (107650 if method == "Check" else 102650)
                    await update_draft_hours(db, cid, admin, result.id, item_id, [
                        DraftDayEdit(day=start + timedelta(days=1), previous_minutes=540, minutes=600)
                    ])
                    assert (run.total_regular_hours, run.total_overtime_hours, run.total_gross_pay_cents) == (46, 0, 104650)
                    for stale in ({}, {item_id: 300}):
                        with pytest.raises(HTTPException) as denied:
                            await finalize_payroll_run(db, result.id, cid, admin, reviewed_cash_minutes=stale)
                        assert denied.value.status_code == 409
                    await finalize_payroll_run(db, result.id, cid, admin, reviewed_cash_minutes={item_id: 360})
                    with pytest.raises(HTTPException) as locked:
                        await update_draft_payment_method(result.id, item_id, change, actor, db)
                    assert locked.value.status_code == 409
                punches = await db.execute(select(TimeEntry.clock_in_at, TimeEntry.clock_out_at)
                                           .where(TimeEntry.company_id == cid).order_by(TimeEntry.clock_in_at))
                assert punches.all() == shifts
            await tx.rollback()
    finally:
        await engine.dispose()
