from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from openpyxl import load_workbook

from app.pdf_templates.payroll_report import AccentCard
from app.schemas.payroll import PayrollLineItemResponse
from app.services.export_service import generate_payroll_excel, payroll_run_to_report_rows, render_payroll_report_pdf
from app.services.payroll_report_data import compute_payroll_report_totals


def line(name, method, cents, vacation=0):
    return SimpleNamespace(
        employee_id=name,
        employee=SimpleNamespace(name=name, payment_method="Direct Deposit"),
        details_json={"payment_method": method, "vacation_pay_cents": vacation,
                      "vacation_minutes": 2400 if vacation else 0},
        total_pay_cents=cents, regular_pay_cents=cents - vacation, overtime_pay_cents=0,
        regular_minutes=0, overtime_minutes=0, total_minutes=0, pay_rate_cents=0,
        exceptions_count=0,
    )


@pytest.mark.asyncio
async def test_payroll_exports_use_saved_methods_and_count_vacation_once(monkeypatch):
    run = SimpleNamespace(
        company=None, generator=None, payroll_type=SimpleNamespace(value="BIWEEKLY"),
        status=SimpleNamespace(value="FINALIZED"), generated_at=datetime(2026, 12, 30),
        period_start_date=date(2026, 12, 14), period_end_date=date(2026, 12, 27),
        total_regular_hours=0, total_overtime_hours=0, total_gross_pay_cents=710015,
        line_items=[
            line("No punches", "Check", 0), line("No shifts", "Cash", 0),
            line("A", "Check", 180000), line("B", "Cash", 97350),
            line("C", "Check", 140000, vacation=70000), line("D", "Cash", 99165),
            line("E", "Check", 108500), line("F", "Check", 85000),
        ],
    )
    labels = ["Gross pay", "Avg. per employee", "Cash pay", "Check pay"]
    values = [7100.15, 1183.36, 1965.15, 5135]
    cards = []
    draw = AccentCard.draw

    def record_card(card):
        cards.append((card.label, card.value))
        draw(card)

    monkeypatch.setattr(AccentCard, "draw", record_card)
    assert render_payroll_report_pdf(run).startswith(b"%PDF")
    assert cards == [(label, f"${value:,.2f}") for label, value in zip(labels, values)]

    book = load_workbook(await generate_payroll_excel(None, run))
    report = book["Payroll Report"]
    assert [cell.value for cell in report[8][::2]] == labels
    assert [cell.value for cell in report[9][::2]] == values
    assert "Direct Deposit" not in book.sheetnames
    for method, names, amount in [("Cash", ["B", "D"], 1965.15), ("Check", ["A", "C", "E", "F"], 5135)]:
        rows = list(book[method].values)
        assert [row[0] for row in rows[4:-1]] == names
        assert rows[-1][-1] == amount
    assert book["Check"]["D6"].value == 700
    assert len(run.line_items) == 8
    for sheet in book:
        for row in sheet.values:
            assert "No punches" not in row and "No shifts" not in row


@pytest.mark.asyncio
async def test_empty_run_keeps_zero_hours_on_screen_only():
    empty = line("No punches", "Check", 0)
    empty.employee_id = uuid4()
    empty.pay_rate_cents = 1500
    empty.details_json.update(time_entry_ids=[], days={}, exceptions=[])
    response = PayrollLineItemResponse(
        id=uuid4(), employee_name=empty.employee.name, overtime_multiplier=Decimal("1.5"),
        **vars(empty),
    ).model_dump()
    assert response["total_minutes"] == 0 and response["included_in_export"] is False
    run = SimpleNamespace(
        company=None, generator=None, payroll_type=SimpleNamespace(value="WEEKLY"),
        status=SimpleNamespace(value="DRAFT"), generated_at=datetime(2026, 12, 30),
        period_start_date=date(2026, 12, 21), period_end_date=date(2026, 12, 27),
        total_regular_hours=0, total_overtime_hours=0, total_gross_pay_cents=0,
        line_items=[empty],
    )
    assert payroll_run_to_report_rows(run) == []
    assert render_payroll_report_pdf(run).startswith(b"%PDF")
    book = load_workbook(await generate_payroll_excel(None, run))
    assert "Check" not in book.sheetnames
    assert book.active["A9"].value == 0


def test_export_keeps_work_and_pay_even_without_hours_or_rate():
    empty = line("Empty", "Check", 0)
    empty.details_json.update(time_entry_ids=[], days={}, exceptions=[])
    salary = line("Salary", "Check", 150000)
    salary.details_json.update(pay_method="SALARIED")
    leave = line("Leave", "Check", 70000, vacation=70000)
    rooms = line("Rooms", "Cash", 0)
    rooms.details_json.update(pay_method="PER_ROOM", rooms_cleaned=2)
    manual = line("Manual", "Check", 0)
    manual.regular_minutes = manual.total_minutes = 60
    punch = line("Rounded to zero", "Cash", 0)
    punch.details_json.update(time_entry_ids=["shift"])
    run = SimpleNamespace(line_items=[empty, salary, leave, rooms, manual, punch])
    assert [row["employee_name"] for row in payroll_run_to_report_rows(run)] == [
        "Salary", "Leave", "Rooms", "Manual", "Rounded to zero",
    ]


def test_payroll_summary_counts_unique_employees_and_handles_missing_methods():
    rows = [
        {"employee_id": "a", "payment_method": "Direct Deposit", "total_pay": 1},
        {"employee_id": "b", "total_pay": 1.01},
        {"employee_id": "b", "payment_method": "Check", "total_pay": 0},
    ]
    totals = compute_payroll_report_totals(rows)
    assert [value for _, value in totals["kpis"]] == [Decimal("2.01"), Decimal("1.01"), 0, 0]
    assert totals["payment_totals"]["Unassigned"] == Decimal("1.01")
    assert totals["payment_totals"]["Direct Deposit"] == 1
    assert compute_payroll_report_totals([])["kpis"][1][1] is None
    mismatch = compute_payroll_report_totals(rows, total_gross_pay=3)
    assert not mismatch["balanced"]
    assert [value for _, value in mismatch["kpis"][2:]] == [None, None]


@pytest.mark.asyncio
@pytest.mark.parametrize("with_hourly", [True, False])
async def test_pay_basis_sections_hide_nonhourly_time(monkeypatch, with_hourly):
    from reportlab.platypus import Paragraph

    rooms = line("Arden", "Check", 22000, vacation=4000)
    rooms.details_json.update(pay_method="PER_ROOM", rooms_cleaned=30, rooms_by_date={"2026-12-15": 30})
    rooms.pay_rate_cents = 600
    salary = line("Blair", "Check", 175000)
    salary.pay_rate_cents = 170000
    salary.details_json.update(pay_method="SALARIED")
    for item in (rooms, salary):
        item.regular_minutes, item.overtime_minutes, item.total_minutes = 5850, 405, 6255
        item.details_json.update(vacation_minutes=435, days={"2026-12-15": 6255})

    legacy = line("Zoe", "Check", 64500)
    legacy.regular_minutes, legacy.overtime_minutes, legacy.total_minutes = 2400, 120, 2520
    legacy.regular_pay_cents, legacy.overtime_pay_cents = 60000, 4500
    hourly = line("Casey", "Cash", 56000, vacation=16000)
    hourly.details_json.update(pay_method="HOURLY", vacation_minutes=480, vacation_rate_cents=2000)
    hourly.regular_minutes = hourly.total_minutes = 1200
    run = SimpleNamespace(
        company=None, generator=None, payroll_type=SimpleNamespace(value="BIWEEKLY"),
        status=SimpleNamespace(value="FINALIZED"), generated_at=datetime(2026, 12, 30),
        period_start_date=date(2026, 12, 14), period_end_date=date(2026, 12, 27),
        total_regular_hours=255, total_overtime_hours=15.5,
        total_gross_pay_cents=317500 if with_hourly else 197000,
        line_items=[rooms, legacy, salary, hourly] if with_hourly else [rooms, salary],
    )
    drawn = []
    draw = Paragraph.draw

    def record_text(paragraph):
        drawn.append(paragraph.getPlainText())
        draw(paragraph)

    monkeypatch.setattr(Paragraph, "draw", record_text)
    assert render_payroll_report_pdf(run).startswith(b"%PDF")
    book = load_workbook(await generate_payroll_excel(None, run))
    report = [[cell for cell in row if cell is not None] for row in list(book.active.values)[12:]]
    report = [row for row in report if row]
    assert report[-1] == ["Total gross pay", run.total_gross_pay_cents / 100]
    assert [row[0] for row in list(book["Check"].values)[4:-1]] == (
        ["Zoe", "Blair", "Arden"] if with_hourly else ["Blair", "Arden"]
    )
    assert list(book["Daily Rooms"].values)[4][:3] == ("Arden", "2026-12-15", 30)
    if with_hourly:
        assert report[0] == ["Hourly  ·  60.00 regular hrs  ·  2.00 OT hrs", 1205]
        assert [row[0] for row in report[2:4]] == ["Casey", "Zoe"]
        assert drawn.index("Regular hrs") < drawn.index("Zoe") < drawn.index("Salaried")
        assert [row[0] for row in list(book["Daily Hours"].values)[4:]] == ["Casey", "Zoe"]
        assert list(book["Vacation"].values)[1:] == [("Casey", 8, 20, 160)]
    else:
        assert "Daily Hours" not in book and "Vacation" not in book
        assert report[0][0] == "Salaried"
        assert "Regular hrs" not in drawn

    assert report[-7:-1] == [
        ["Salaried", 1750],
        ["Employee", "Base salary", "Gross pay", "Payment method"],
        ["Blair", 1700, 1750, "Check"],
        ["Per room  ·  30 rooms", 220],
        ["Employee", "Rooms", "Rate / room", "Room pay", "Vacation pay", "Gross pay", "Payment method"],
        ["Arden", 30, 6, 180, 40, 220, "Check"],
    ]
    assert drawn.index("Base salary") < drawn.index("Rooms") < drawn.index("Arden")
    nonhourly = " ".join(drawn[drawn.index("Salaried"):])
    assert "$1,750.00" in nonhourly and "$220.00" in nonhourly
    for hidden in ("hrs", "hours", "97.50", "6.75", "7.25h"):
        assert hidden not in nonhourly.lower()
