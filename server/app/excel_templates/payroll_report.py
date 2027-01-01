"""
Professional Payroll Excel Report Generator

Matches the ClockInn payroll PDF visual language:
- Slate hero banner
- Meta strip + KPI cards
- Styled earnings table
- Daily hours breakdown sheet
"""
from __future__ import annotations

from datetime import date, datetime
from io import BytesIO
from typing import Any, Dict, List, Optional

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.page import PageMargins


from app.services.payroll_report_data import (
    EARNINGS_COLUMNS, PAY_BASES, _row_rooms, compute_payroll_report_totals,
    earnings_values, pay_basis, pay_basis_groups, payment_groups, payment_method, section_summary,
)

USD = '"$"#,##0.00'


def generate_payroll_excel_report(
    company_name: str,
    payroll_type: str,
    period_start: date,
    period_end: date,
    generated_at: datetime,
    generated_by: str,
    status: str,
    rows: List[Dict[str, Any]],
    *,
    pay_date: Optional[date] = None,
    total_gross_pay: Optional[float] = None,
) -> BytesIO:
    """
    Build a professional payroll Excel workbook.

    Each row dict supports:
      employee_name, regular_hours, ot_hours, rate, regular_pay, ot_pay,
      total_pay, exceptions (int), days (optional dict date->minutes),
      total_minutes (optional fallback when days missing),
      pay_method (HOURLY | PER_ROOM | SALARIED), payment_method, rooms_cleaned, rooms_by_date
    """
    # Palette (slate / ClockInn admin UI)
    SLATE_900 = "0F172A"
    SLATE_800 = "1E293B"
    SLATE_700 = "334155"
    SLATE_500 = "64748B"
    SLATE_200 = "E2E8F0"
    SLATE_50 = "F8FAFC"
    WHITE = "FFFFFF"
    EMERALD = "059669"
    AMBER = "D97706"
    ZEBRA = "F1F5F9"

    thin = Border(
        left=Side(style="thin", color=SLATE_200),
        right=Side(style="thin", color=SLATE_200),
        top=Side(style="thin", color=SLATE_200),
        bottom=Side(style="thin", color=SLATE_200),
    )

    company = company_name or "Company"
    type_label = (payroll_type or "").replace("_", " ").title()
    status_raw = (status or "DRAFT").strip().upper()
    status_label = status_raw.title()
    period_str = f"{period_start.strftime('%b %d, %Y')} – {period_end.strftime('%b %d, %Y')}"
    pay_date_str = pay_date.strftime("%b %d, %Y") if pay_date else ""
    generated_str = generated_at.strftime("%b %d, %Y · %I:%M %p")
    prepared_by = generated_by or "System"

    totals = compute_payroll_report_totals(rows, total_gross_pay)
    sections = pay_basis_groups(rows)
    groups = payment_groups(row for group in sections.values() for row in group)
    employee_count = totals["employee_count"]

    if status_raw in ("FINALIZED", "FINAL"):
        status_fill = PatternFill(start_color=EMERALD, end_color=EMERALD, fill_type="solid")
    elif status_raw in ("VOID", "VOIDED"):
        status_fill = PatternFill(start_color="DC2626", end_color="DC2626", fill_type="solid")
    else:
        status_fill = PatternFill(start_color=AMBER, end_color=AMBER, fill_type="solid")

    wb = Workbook()
    wb.remove(wb.active)

    # ── Sheet 1: Payroll Report ──────────────────────────────────────────
    ws = wb.create_sheet("Payroll Report", 0)
    for col, width in {
        "A": 30, "B": 19, "C": 13, "D": 14,
        "E": 16, "F": 16, "G": 16, "H": 19,
    }.items():
        ws.column_dimensions[col].width = width

    ws.sheet_view.showGridLines = False
    # Hero
    ws.merge_cells("A1:H1")
    hero = ws["A1"]
    hero.value = "PAYROLL REPORT"
    hero.font = Font(name="Calibri", bold=True, size=11, color="94A3B8")
    hero.fill = PatternFill(start_color=SLATE_900, end_color=SLATE_900, fill_type="solid")
    hero.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws.row_dimensions[1].height = 22

    ws.merge_cells("A2:H2")
    title = ws["A2"]
    title.value = company
    title.data_type = "s"
    title.font = Font(name="Calibri", bold=True, size=20, color=WHITE)
    title.fill = PatternFill(start_color=SLATE_900, end_color=SLATE_900, fill_type="solid")
    title.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws.row_dimensions[2].height = 32

    ws.merge_cells("A3:H3")
    subtitle = ws["A3"]
    subtitle.value = (
        "  ·  ".join(part for part in [period_str, f"Pay date {pay_date_str}" if pay_date_str else "", type_label] if part)
        or period_str
    )
    subtitle.font = Font(name="Calibri", size=11, color="CBD5E1")
    subtitle.fill = PatternFill(start_color=SLATE_900, end_color=SLATE_900, fill_type="solid")
    subtitle.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws.row_dimensions[3].height = 24
    ws.row_dimensions[4].height = 10

    # Meta strip
    meta_labels = ["Generated", "Prepared By", "Employees", "Status", "Period Start", "Period End", "Type", "Pay Date"]
    meta_values = [
        generated_str,
        prepared_by,
        employee_count,
        status_label,
        period_start.strftime("%b %d, %Y"),
        period_end.strftime("%b %d, %Y"),
        type_label,
        pay_date_str or "—",
    ]
    for col_idx, label in enumerate(meta_labels, start=1):
        cell = ws.cell(row=5, column=col_idx, value=label or None)
        cell.font = Font(name="Calibri", size=8, bold=True, color=SLATE_500)
        cell.fill = PatternFill(start_color=SLATE_50, end_color=SLATE_50, fill_type="solid")
        cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        cell.border = thin
    for col_idx, value in enumerate(meta_values, start=1):
        cell = ws.cell(row=6, column=col_idx, value=value if value != "" else None)
        if isinstance(value, str):
            cell.data_type = "s"
        cell.font = Font(name="Calibri", size=10, bold=True, color=SLATE_900)
        cell.fill = PatternFill(start_color=SLATE_50, end_color=SLATE_50, fill_type="solid")
        cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        cell.border = thin

    status_cell = ws.cell(row=6, column=4)
    status_cell.fill = status_fill
    status_cell.font = Font(name="Calibri", size=10, bold=True, color=WHITE)
    status_cell.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[5].height = 16
    ws.row_dimensions[6].height = 22
    ws.row_dimensions[7].height = 12

    # KPI cards
    for c1, (label, value) in zip((1, 3, 5, 7), totals["kpis"]):
        c2 = c1 + 1
        ws.merge_cells(start_row=8, start_column=c1, end_row=8, end_column=c2)
        ws.merge_cells(start_row=9, start_column=c1, end_row=9, end_column=c2)

        label_border = Border(
            left=Side(style="thin", color=SLATE_200),
            right=Side(style="thin", color=SLATE_200),
            top=Side(style="medium", color=SLATE_700),
            bottom=Side(style="thin", color=SLATE_200),
        )
        label_fill = PatternFill(start_color=WHITE, end_color=WHITE, fill_type="solid")

        label_cell = ws.cell(row=8, column=c1, value=label)
        label_cell.font = Font(name="Calibri", size=8, bold=True, color=SLATE_500)
        label_cell.fill = label_fill
        label_cell.alignment = Alignment(horizontal="center", vertical="center")
        label_cell.border = label_border
        partner = ws.cell(row=8, column=c2)
        partner.border = label_border
        partner.fill = label_fill

        value_fill = PatternFill(start_color=SLATE_50, end_color=SLATE_50, fill_type="solid")
        value_cell = ws.cell(row=9, column=c1, value=value if value is not None else "—")
        value_cell.font = Font(name="Calibri", size=16, bold=True, color=SLATE_900)
        value_cell.fill = value_fill
        value_cell.alignment = Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
        value_cell.number_format = USD
        value_cell.border = thin
        partner_v = ws.cell(row=9, column=c2)
        partner_v.border = thin
        partner_v.fill = value_fill

    ws.row_dimensions[8].height = 18
    ws.row_dimensions[9].height = 28
    ws.row_dimensions[10].height = 14

    ws.merge_cells("A11:H11")
    section = ws["A11"]
    section.value = "Employee earnings"
    section.font = Font(name="Calibri", bold=True, size=12, color=SLATE_900)
    section.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws.row_dimensions[11].height = 20

    ws.merge_cells("A12:H12")
    section_sub = ws["A12"]
    other = [f"{method}  ${amount:,.2f}" for method, amount in totals["payment_totals"].items()
             if amount and method not in ("Cash", "Check")]
    section_sub.value = "   ·   ".join(other) or "Gross pay includes vacation pay"
    if not totals["balanced"]:
        section_sub.value = "Payment totals do not match gross pay. Review this run."
    section_sub.font = Font(name="Calibri", size=9, color=SLATE_500)
    section_sub.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws.row_dimensions[12].height = 16

    def write_row(index, values, spans, fill, *, band=False, formats=()):
        col = 1
        for i, (value, span) in enumerate(zip(values, spans)):
            if span > 1:
                ws.merge_cells(start_row=index, start_column=col, end_row=index, end_column=col + span - 1)
            cell = ws.cell(index, col, value)
            if isinstance(value, str):
                cell.data_type = "s"
            cell.font = Font(name="Calibri", size=10, bold=band or col in (1, 7),
                             color=WHITE if band else SLATE_900)
            cell.fill = PatternFill("solid", fgColor=fill)
            cell.border = thin
            cell.alignment = Alignment(horizontal="left" if col == 1 else "center",
                                       vertical="center", indent=1 if col == 1 else 0, shrink_to_fit=True)
            if formats and formats[i]:
                cell.number_format = formats[i]
            col += span
        ws.row_dimensions[index].height = 22 if band else 20

    # Keep gross in G and payment method in H across all three layouts.
    spans = {
        "HOURLY": (1, 1, 1, 1, 1, 1, 1, 1),
        "SALARIED": (4, 2, 1, 1),
        "PER_ROOM": (2, 1, 1, 1, 1, 1, 1),
    }
    index = 13
    for basis, group in sections.items():
        label, gross = section_summary(basis, group)
        write_row(index, [label, gross, None], (6, 1, 1), SLATE_900,
                  band=True, formats=(None, USD, None))
        fields = EARNINGS_COLUMNS[basis]
        headers = ["Employee", *(title for _, title in fields), "Gross pay", "Payment method"]
        write_row(index + 1, headers, spans[basis], SLATE_700, band=True)
        formats = [None]
        for key, _ in fields:
            formats.append("0" if key == "rooms_cleaned" else "0.00" if key.endswith("_hours") else USD)
        formats.extend([USD, None])
        index += 2
        for i, row in enumerate(group):
            values = [str(row.get("employee_name", "")), *earnings_values(basis, row),
                      row.get("total_pay") or 0, payment_method(row)]
            write_row(index, values, spans[basis], ZEBRA if i % 2 else WHITE, formats=formats)
            index += 1
        ws.row_dimensions[index].height = 8
        index += 1

    write_row(index, ["Total gross pay", totals["total_gross_pay"], None], (6, 1, 1),
              SLATE_800, band=True, formats=(None, USD, None))
    ws.freeze_panes = "A13"
    ws.page_setup.orientation = "landscape"
    ws.page_margins = PageMargins(left=0.5, right=0.5, top=0.5, bottom=0.5)
    ws.page_setup.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0

    # Separate printable payment lists use the line amounts already included in gross.
    for method, group in groups.items():
        sheet = wb.create_sheet(method)
        sheet.sheet_view.showGridLines = False
        for col, width in zip("ABCDEF", (34, 16, 16, 17, 16, 18)):
            sheet.column_dimensions[col].width = width
        for idx, label in enumerate((f"{method}  ·  {status_label}", company, subtitle.value), 1):
            sheet.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=6)
            cell = sheet.cell(idx, 1, label)
            cell.data_type = "s"
            cell.font = Font(name="Calibri", size=15 if idx == 1 else 10, color=WHITE, bold=idx == 1)
            cell.fill = PatternFill("solid", fgColor=SLATE_900)
            cell.alignment = Alignment(vertical="center", indent=1, shrink_to_fit=True)
            sheet.row_dimensions[idx].height = 28 if idx == 1 else 20

        sheet.append(["Employee", "Regular pay", "OT pay", "Vacation pay", "Pay basis", "Gross pay"])
        for idx, row in enumerate(group, 5):
            sheet.append([str(row.get("employee_name", "")), row.get("regular_pay", 0),
                          row.get("ot_pay", 0), row.get("vacation_pay", 0),
                          PAY_BASES[pay_basis(row)], row.get("total_pay", 0)])
            sheet.cell(idx, 1).data_type = "s"
        sheet.append([f"{method} total", None, None, None, None, totals["payment_totals"][method]])
        last_row = sheet.max_row
        for idx, cells in enumerate(sheet.iter_rows(min_row=4), 4):
            band = idx in (4, last_row)
            sheet.row_dimensions[idx].height = 22 if band else 20
            for cell in cells:
                cell.font = Font(name="Calibri", size=10, color=WHITE if band else SLATE_900,
                                 bold=band or cell.column == 6)
                cell.fill = PatternFill("solid", fgColor=SLATE_700 if band else ZEBRA if idx % 2 == 0 else WHITE)
                cell.alignment = Alignment(horizontal="left" if cell.column == 1 else "right",
                                           vertical="center", indent=1, shrink_to_fit=True)
                if idx > 4 and cell.column in (2, 3, 4, 6):
                    cell.number_format = USD
        sheet.freeze_panes = "A5"
        sheet.auto_filter.ref = f"A4:F{last_row - 1}"
        sheet.print_title_rows = "1:4"
        sheet.page_setup.fitToPage = True
        sheet.page_setup.fitToWidth = 1
        sheet.page_setup.fitToHeight = 0

    def daily_entries(row, rooms):
        exceptions = int(row.get("exceptions") or 0)
        note = f"{exceptions} exception(s)" if exceptions else ""
        if rooms:
            daily = row.get("rooms_by_date") or {}
            fallback = _row_rooms(row)
        else:
            daily = row.get("days") or {}
            fallback = row.get("total_minutes") or 0
            if row.get("review_hours"):
                yield "—", fallback, "Manual payroll hours"
                return
            if not fallback:
                fallback = (float(row.get("regular_hours") or 0) + float(row.get("ot_hours") or 0)) * 60
        if not daily:
            yield "—", fallback, note or "Period total"
            return
        for i, (day, quantity) in enumerate(sorted(daily.items())):
            try:
                quantity = int(quantity) if rooms else float(quantity)
            except (TypeError, ValueError):
                quantity = 0
            yield day, quantity, note if i == 0 else None

    for basis in ("HOURLY", "PER_ROOM"):
        if basis not in sections:
            continue
        rooms = basis == "PER_ROOM"
        detail = wb.create_sheet("Daily Rooms" if rooms else "Daily Hours")
        detail.sheet_view.showGridLines = False
        headers = ["Employee", "Date", "Rooms", "Notes"] if rooms else [
            "Employee", "Date", "Minutes", "Hours", "Notes"
        ]
        widths = (30, 16, 12, 26) if rooms else (30, 16, 12, 12, 26)
        for col, width in zip("ABCDE", widths):
            detail.column_dimensions[col].width = width
        for idx, title in enumerate((detail.title, f"{company}  ·  {subtitle.value}"), 1):
            detail.merge_cells(start_row=idx, start_column=1, end_row=idx, end_column=len(headers))
            cell = detail.cell(idx, 1, title)
            cell.data_type = "s"
            cell.font = Font(name="Calibri", bold=True, size=13 if idx == 1 else 10, color=WHITE)
            cell.fill = PatternFill("solid", fgColor=SLATE_900)
            cell.alignment = Alignment(vertical="center", indent=1, shrink_to_fit=True)
            detail.row_dimensions[idx].height = 24
        detail.append([])
        detail.append(headers)
        detail_row = 5
        for row in sections[basis]:
            for day, qty, note in daily_entries(row, rooms):
                values = [str(row.get("employee_name", "Unknown")), day, qty]
                if not rooms:
                    values.append(qty / 60)
                detail.append([*values, note])
                detail.cell(detail_row, 1).data_type = "s"
                if not rooms:
                    detail.cell(detail_row, 4).number_format = "0.00"
                detail_row += 1

        for idx, cells in enumerate(detail.iter_rows(min_row=4), 4):
            detail.row_dimensions[idx].height = 20
            for cell in cells:
                cell.font = Font(name="Calibri", size=10, color=WHITE if idx == 4 else SLATE_900,
                                 bold=idx == 4 or cell.column == 1)
                cell.fill = PatternFill("solid", fgColor=SLATE_700 if idx == 4 else ZEBRA if idx % 2 == 0 else WHITE)
                cell.alignment = Alignment(vertical="center", indent=1, shrink_to_fit=True)
                cell.border = thin
        detail.auto_filter.ref = f"A4:{detail.cell(detail.max_row, len(headers)).coordinate}"
        detail.freeze_panes = "A5"
        detail.print_title_rows = "1:4"
        detail.oddFooter.center.text = "ClockInn Pro  ·  Confidential — for internal payroll use only"

    vacation = [row for row in sections.get("HOURLY", []) if row.get("vacation_hours")]
    if vacation:
        sheet = wb.create_sheet("Vacation")
        sheet.append(["Employee", "Vacation hours", "Hourly rate", "Vacation pay (included in gross)"])
        for row in vacation:
            sheet.append([str(row["employee_name"]), row["vacation_hours"], row["vacation_rate"], row["vacation_pay"]])
            sheet.cell(sheet.max_row, 1).data_type = "s"
        for col, width in zip("ABCD", (36, 20, 18, 36)):
            sheet.column_dimensions[col].width = width
        for cell in sheet[1]:
            cell.font = Font(bold=True)
        for hours, rate, pay in sheet.iter_rows(min_row=2, min_col=2, max_col=4):
            hours.number_format = "0.00"
            rate.number_format = pay.number_format = '"$"#,##0.00'
        sheet.freeze_panes = "A2"

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer
