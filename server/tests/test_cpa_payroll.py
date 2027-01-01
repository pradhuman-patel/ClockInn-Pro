from datetime import date, datetime
from decimal import Decimal
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook

from app.api.v1.endpoints.payroll import export_payroll_endpoint
from app.excel_templates.cpa_payroll import cpa_filename, cpa_subject, generate_cpa_workbook
from app.models.payroll import PayrollType


def item(name, rate, minutes, cents, method="Check", **details):
    return SimpleNamespace(
        employee=SimpleNamespace(name=name, payment_method="Cash"),
        pay_rate_cents=rate, regular_minutes=minutes, overtime_minutes=0,
        overtime_multiplier=Decimal("1.50"), total_pay_cents=cents,
        details_json={"payment_method": method, **details},
    )


def run(lines):
    return SimpleNamespace(
        company=SimpleNamespace(name="Sample Inn", settings_json={"cpa_firm_name": "Test Firm"}),
        period_start_date=date(2026, 12, 14), period_end_date=date(2026, 12, 27),
        payroll_type=PayrollType.BIWEEKLY, line_items=lines,
    )


def sample_run():
    return run([
        item("No punches", 1500, 0, 0, time_entry_ids=[]),
        item("Fixed", 180000, 0, 180000, pay_method="SALARIED", vacation_minutes=120),
        item("Cash only", 1100, 5310, 97350, "Cash"),
        item("Leave", 1750, 2400, 140000, vacation_minutes=2400),
        item("Bank", 1200, 60, 1200, "Direct Deposit"),
        item("Regular", 1500, 3420, 85500),
        item("Unknown", 2000, 120, 4000, None),
        item("Hourly", 1500, 4320, 108000),
    ])


@pytest.mark.asyncio
async def test_cpa_download_filters_run_methods_and_keeps_template_layout():
    payroll = sample_run()
    db = Mock(commit=AsyncMock(), execute=AsyncMock(return_value=Mock(
        scalar_one_or_none=lambda: payroll)))
    user = SimpleNamespace(id=uuid4(), company_id=uuid4())
    response = await export_payroll_endpoint(str(uuid4()), "cpa", user, db)
    assert response.headers["content-disposition"] == 'attachment; filename="12_14_2026 - 12_27_2026 SAMPLE INN.xlsx"'
    assert db.add.call_args.args[0].metadata_json == {"format": "cpa"}
    data = b"".join([chunk async for chunk in response.body_iterator])
    book = load_workbook(BytesIO(data), data_only=True)
    assert book.sheetnames == ["Sheet1"]
    s = book.active
    assert [s[f"B{i}"].value for i in range(1, 6)] == [
        "Test Firm", "Sample Inn", "12/14/2026 - 12/27/2026",
        datetime(2027, 1, 1), "BI-WEEKLY (Bi-Weekly)",
    ]
    assert s["A1"].fill.fgColor.rgb == "FFB4C6E7"
    assert s["I9"].fill.fgColor.rgb == "FFF7CAAC"
    assert s.max_column == 9 and s.max_row == 22
    assert [s[f"A{i}"].value for i in range(10, 14)] == [1, 2, 3, 4]
    assert [s[f"B{i}"].value for i in range(10, 22)] == [
        "Fixed", "Leave", "Regular", "Hourly", *([None] * 8),
    ]
    assert (s["C10"].value, s["D10"].value, s["H10"].value, s["I10"].value) == (1800, 1, 2, 1800)
    assert (s["H11"].value, s["I11"].value, s["I22"].value) == (40, 1400, 5135)
    formulas = load_workbook(BytesIO(data)).active
    assert formulas["I22"].value == "=SUM(I10:I21)"
    assert "H10" not in formulas["I10"].value
    assert "C11*H11" in formulas["I11"].value


def test_cpa_names_follow_employer_and_actual_period():
    payroll = sample_run()
    payroll.company.name = "Lake View Inn LLC"
    assert cpa_subject(payroll) == "12/14/2026 - 12/27/2026 - Lake View Inn LLC"
    assert cpa_filename(payroll) == "12_14_2026 - 12_27_2026 LAKE VIEW INN.xlsx"
    payroll.company.name = "Café / North, L.L.C."
    payroll.period_start_date = date(2026, 12, 28)
    payroll.period_end_date = date(2027, 1, 10)
    assert cpa_subject(payroll) == "12/28/2026 - 01/10/2027 - Café / North, L.L.C."
    assert cpa_filename(payroll) == "12_28_2026 - 01_10_2027 CAFÉ - NORTH.xlsx"


def test_cpa_extends_template_and_handles_rates_and_literal_names():
    hourly = item("=1+2", 1500, 30, 3750)
    hourly.overtime_minutes = 60
    hourly.overtime_multiplier = Decimal("2.00")
    # The saved gross can differ from rooms × rate plus vacation.
    rooms = item("Rooms", 525, 0, 3825, pay_method="PER_ROOM", rooms_cleaned=4,
                 vacation_minutes=60, vacation_rate_cents=1500)
    cash = item("Cash rooms", 600, 0, 4800, "Cash", pay_method="PER_ROOM", rooms_cleaned=8)
    payroll = run([hourly, cash, rooms] + [item(str(i), 0, 60, 0) for i in range(11)])
    payroll.payroll_type = PayrollType.WEEKLY
    payroll.period_start_date = date(2026, 12, 21)
    data = generate_cpa_workbook(payroll)
    s = load_workbook(data).active
    assert s["B5"].value == "WEEKLY (Weekly)"
    assert s["B10"].value == "=1+2" and s["B10"].data_type == "s"
    assert s["E10"].value == "=C10*2.00"
    assert (s["B11"].value, s["C11"].value, s["D11"].value) == ("Rooms", 38.25, 1)
    assert "rms" not in s["D11"].number_format
    assert s["I11"].value == "=ROUND(C11*D11,2)"
    assert s["A22"].value == 13 and s["I23"].value == "=SUM(I10:I22)"
    cached = load_workbook(data, data_only=True).active
    assert cached["E10"].value == 30
    assert cached["I11"].value == 38.25
    assert cached["I23"].value == 75.75


@pytest.mark.asyncio
async def test_no_check_payments_does_not_issue_a_blank_report():
    payroll = run([item("Cash", 1500, 60, 1500, "Cash"), item("No punches", 1500, 0, 0)])
    db = Mock(execute=AsyncMock(return_value=Mock(
        scalar_one_or_none=lambda: payroll)))
    user = SimpleNamespace(id=uuid4(), company_id=uuid4())
    with pytest.raises(HTTPException) as exc:
        await export_payroll_endpoint(str(uuid4()), "cpa", user, db)
    assert exc.value.status_code == 422
    db.add.assert_not_called()
