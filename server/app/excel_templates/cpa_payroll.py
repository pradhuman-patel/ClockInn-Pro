"""Check payroll in the CPA's single-sheet A:I layout, without sample personnel."""
from datetime import date
from io import BytesIO
from types import SimpleNamespace

import xlsxwriter

from app.services.payroll_report_data import include_in_payroll_export
from app.services.payroll_schedule_service import pay_date_for_run

CURRENCY = '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)'
FIRST_ROW = 10
TEMPLATE_ROWS = 12


def sample_cpa_workbook() -> BytesIO:
    """Exercise the normal template without accepting any payroll or company data."""
    def sample(name, basis, rate, gross, hours=0, overtime=0, vacation=0):
        return SimpleNamespace(
            employee=SimpleNamespace(name=name), pay_rate_cents=rate, total_pay_cents=gross,
            regular_minutes=hours * 60, overtime_minutes=overtime * 60, overtime_multiplier=1.5,
            details_json={"payment_method": "Check", "pay_method": basis, "vacation_minutes": vacation * 60},
        )

    workbook = generate_cpa_workbook(SimpleNamespace(
        company=SimpleNamespace(name="Sample Inn (fictional)", settings_json={"cpa_firm_name": "TEST - DO NOT PROCESS"}),
        payroll_type=SimpleNamespace(value="WEEKLY"),
        period_start_date=date(2024, 1, 1), period_end_date=date(2024, 1, 7),
        line_items=[
            sample("Sample Employee A", "HOURLY", 2000, 86000, hours=40, overtime=2),
            sample("Sample Employee B", "HOURLY", 1800, 72000, hours=32, vacation=8),
            sample("Sample Employee C", "SALARIED", 120000, 120000),
            sample("Sample Employee D", "PER_ROOM", 700, 35000),
        ],
    ))
    if workbook is None:
        raise RuntimeError("The CPA sample workbook is empty")
    return workbook


def generate_cpa_workbook(run) -> BytesIO | None:
    """Use only the method recorded on the run, even if the employee profile changed."""
    checks = [
        item for item in run.line_items
        if (item.details_json or {}).get("payment_method") == "Check"
        and include_in_payroll_export(item)
    ]
    if not checks:
        return None
    result = BytesIO()
    settings = run.company.settings_json or {}
    start, end = run.period_start_date, run.period_end_date
    schedule = "BI-WEEKLY (Bi-Weekly)" if run.payroll_type.value == "BIWEEKLY" else "WEEKLY (Weekly)"
    with xlsxwriter.Workbook(result, {"in_memory": True}) as book:
        sheet = book.add_worksheet("Sheet1")
        sheet.set_landscape()
        sheet.fit_to_pages(1, 0)
        sheet.repeat_rows(0, 8)
        sheet.set_margins(0.7, 0.7, 0.75, 0.75)
        sheet.set_default_row(21)
        for i, width in enumerate([23, 38, 16, 12, 15, 13, 12, 13, 17]):
            sheet.set_column(i, i, width)

        # Match the template's blue information block and peach two-line header.
        meta = {"font_size": 16, "bold": True, "bg_color": "#B4C6E7",
                "align": "left", "valign": "vcenter", "shrink": True}
        label = book.add_format(meta)
        date_format = book.add_format({**meta, "num_format": "mm/dd/yyyy"})
        for row, (key, value) in enumerate([
            ("Firm:", settings.get("cpa_firm_name") or ""),
            ("Employer:", run.company.name),
            ("Pay Period:", f"{start:%m/%d/%Y} - {end:%m/%d/%Y}"),
            ("Pay Date:", pay_date_for_run(end, settings)),
            ("Pay Schedule:", schedule),
        ], 1):
            sheet.set_row(row - 1, 25)
            sheet.write_string(f"A{row}", key, label)
            if row == 4:
                sheet.write_datetime("B4", value, date_format)
            else:
                sheet.write_string(f"B{row}", value, label)

        base = {"font_size": 14, "border": 1, "valign": "vcenter", "shrink": True}
        centered = {**base, "align": "center"}
        heading = book.add_format({**centered, "bold": True, "bg_color": "#F7CAAC"})
        sheet.write_row("A8", ["Employee", "Employee", "Salaried", "Regular", "Overtime",
                               "Overtime", "Holiday", "Vacation", "Total"], heading)
        sheet.write_row("A9", ["Number", "Name", "/ Hourly", "Hours", "Rate",
                               "Hours", "Hours", "Hours", ""], heading)

        number = book.add_format({**centered, "bold": True})
        name = book.add_format(base)
        hours = book.add_format({**centered, "num_format": "0.00"})
        unit = book.add_format(centered)
        money = book.add_format({**base, "num_format": CURRENCY})
        gross = book.add_format({**base, "num_format": CURRENCY, "bold": True})
        total = book.add_format({**base, "bold": True})

        last = FIRST_ROW + max(TEMPLATE_ROWS, len(checks)) - 1
        for row in range(FIRST_ROW, last + 1):
            for col, style in enumerate((number, name, money, hours, money, hours, hours, hours, gross)):
                sheet.write_blank(row - 1, col, None, style)

        for row, item in enumerate(checks, FIRST_ROW):
            details = item.details_json or {}
            basis = details.get("pay_method", "HOURLY")
            vacation = (details.get("vacation_minutes") or 0) / 60
            sheet.write_number(f"A{row}", row - FIRST_ROW + 1, number)
            sheet.write_string(f"B{row}", item.employee.name if item.employee else "Unknown", name)
            # CPA reports per-room earnings as one fixed payment, including any leave.
            fixed_pay = basis in ("SALARIED", "PER_ROOM")
            rate = item.total_pay_cents if fixed_pay else item.pay_rate_cents
            sheet.write_number(f"C{row}", rate / 100, money)
            sheet.write_number(f"F{row}", item.overtime_minutes / 60 if basis == "HOURLY" else 0, hours)
            sheet.write_number(f"G{row}", 0, hours)
            sheet.write_number(f"H{row}", vacation, hours)

            # The template represents fixed salary with one pay-period unit.
            if fixed_pay:
                sheet.write_number(f"D{row}", 1, unit)
                formula = f"=ROUND(C{row}*D{row},2)"
            else:
                sheet.write_number(f"D{row}", item.regular_minutes / 60, hours)
                multiplier = item.overtime_multiplier
                sheet.write_formula(f"E{row}", f"=C{row}*{multiplier}", money,
                                    float(multiplier) * item.pay_rate_cents / 100)
                # Round each component separately, as in payroll. Displayed hours
                # have two decimals but the underlying values retain full minutes.
                formula = (f"=ROUND(C{row}*D{row},2)+ROUND(E{row}*F{row},2)"
                           f"+ROUND(E{row}*G{row},2)+ROUND(C{row}*H{row},2)")
            sheet.write_formula(f"I{row}", formula, gross, item.total_pay_cents / 100)

        footer = last + 1
        sheet.write_row(f"A{footer}", ["", "Totals", "", "", ""], total)
        for col, value in (
            ("F", sum(i.overtime_minutes for i in checks
                      if (i.details_json or {}).get("pay_method", "HOURLY") == "HOURLY") / 60),
            ("G", 0),
            ("H", sum((i.details_json or {}).get("vacation_minutes") or 0 for i in checks) / 60),
            ("I", sum(i.total_pay_cents for i in checks) / 100),
        ):
            sheet.write_formula(f"{col}{footer}", f"=SUM({col}{FIRST_ROW}:{col}{last})",
                                gross if col == "I" else total, value)
        sheet.print_area(f"A1:I{footer}")

    result.seek(0)
    return result
