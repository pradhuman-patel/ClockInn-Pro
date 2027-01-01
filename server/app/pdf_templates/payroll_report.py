"""
Professional Payroll Report PDF Generator

Clean, modern payroll export aligned with the ClockInn admin UI:
- Slate hero band with company identity and period
- KPI summary cards
- Refined employee earnings table
- Confidential footer with page numbers
"""
from typing import List, Optional
from html import escape as sanitize_html
from datetime import datetime, date
from io import BytesIO
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.units import inch
from reportlab.lib.enums import TA_LEFT, TA_CENTER
from reportlab.platypus import (
    SimpleDocTemplate,
    Table,
    TableStyle,
    Paragraph,
    Spacer,
    Flowable,
)
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from app.services.payroll_report_data import (
    EARNINGS_COLUMNS, compute_payroll_report_totals, earnings_values,
    pay_basis_groups, payment_method, section_summary,
)


# Page content width (letter with 0.55" side margins)
CONTENT_WIDTH = 7.4 * inch


def get_company_initials(company_name: str) -> str:
    """Extract initials from company name."""
    if not company_name:
        return "CO"
    words = company_name.split()
    if len(words) == 1:
        return words[0][:2].upper()
    return "".join(w[0].upper() for w in words[:2])


def _status_colors(status: str):
    """Return (bg, text) HexColors for a status pill."""
    key = (status or "").strip().upper()
    if key in ("FINALIZED", "FINAL"):
        return colors.HexColor("#059669"), colors.white
    if key in ("VOID", "VOIDED"):
        return colors.HexColor("#dc2626"), colors.white
    return colors.HexColor("#d97706"), colors.white


class HeroBanner(Flowable):
    """Full-width slate hero with company mark, title, period, and status."""

    def __init__(
        self,
        company_name: str,
        period_str: str,
        payroll_type: str,
        status: str,
        pay_date_str: str = "",
        width: float = CONTENT_WIDTH,
        height: float = 1.15 * inch,
    ):
        Flowable.__init__(self)
        self.company_name = company_name
        self.period_str = period_str
        self.payroll_type = payroll_type
        self.status = status
        self.pay_date_str = pay_date_str
        self.width = width
        self.height = height

    def draw(self):
        c = self.canv
        w, h = self.width, self.height

        # Background
        c.setFillColor(colors.HexColor("#0f172a"))
        c.roundRect(0, 0, w, h, 8, fill=1, stroke=0)

        # Left accent bar
        c.setFillColor(colors.HexColor("#38bdf8"))
        c.rect(0, 0, 4, h, fill=1, stroke=0)

        # Company mark circle
        mark_x, mark_y, mark_r = 28, h / 2, 16
        c.setFillColor(colors.HexColor("#1e293b"))
        c.circle(mark_x, mark_y, mark_r, fill=1, stroke=0)
        c.setStrokeColor(colors.HexColor("#334155"))
        c.setLineWidth(1)
        c.circle(mark_x, mark_y, mark_r, fill=0, stroke=1)

        initials = get_company_initials(self.company_name)
        c.setFillColor(colors.HexColor("#e2e8f0"))
        c.setFont("Helvetica-Bold", 9)
        tw = c.stringWidth(initials, "Helvetica-Bold", 9)
        c.drawString(mark_x - tw / 2, mark_y - 3, initials)

        # Eyebrow
        c.setFillColor(colors.HexColor("#94a3b8"))
        c.setFont("Helvetica", 7.5)
        c.drawString(52, h - 26, "PAYROLL REPORT")

        # Company name
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", 15)
        name = self.company_name[:42]
        c.drawString(52, h - 46, name)

        # Period + type
        c.setFillColor(colors.HexColor("#cbd5e1"))
        c.setFont("Helvetica", 8.5)
        type_label = (self.payroll_type or "").replace("_", " ").title()
        parts = [self.period_str]
        if self.pay_date_str:
            parts.append(f"Pay date {self.pay_date_str}")
        if type_label:
            parts.append(type_label)
        meta = "  ·  ".join(p for p in parts if p)
        c.drawString(52, 18, meta)

        # Status pill (right)
        status_label = (self.status or "Draft").strip().title()
        bg, fg = _status_colors(status_label)
        c.setFont("Helvetica-Bold", 8)
        label_w = c.stringWidth(status_label, "Helvetica-Bold", 8)
        pill_w = label_w + 18
        pill_h = 18
        pill_x = w - pill_w - 18
        pill_y = h - 36
        c.setFillColor(bg)
        c.roundRect(pill_x, pill_y, pill_w, pill_h, 9, fill=1, stroke=0)
        c.setFillColor(fg)
        c.drawString(pill_x + 9, pill_y + 5, status_label)


class AccentCard(Flowable):
    """KPI card with a colored top accent strip."""

    def __init__(self, value: str, label: str, accent, width, height=0.78 * inch):
        Flowable.__init__(self)
        self.value = value
        self.label = label
        self.accent = accent
        self.width = width
        self.height = height

    def draw(self):
        c = self.canv
        w, h = self.width, self.height

        c.setFillColor(colors.HexColor("#f8fafc"))
        c.setStrokeColor(colors.HexColor("#e2e8f0"))
        c.setLineWidth(0.6)
        c.roundRect(0, 0, w, h, 5, fill=1, stroke=1)

        c.setFillColor(self.accent)
        c.rect(0, h - 3.5, w, 3.5, fill=1, stroke=0)

        c.setFillColor(colors.HexColor("#0f172a"))
        size = min(13, (w - 12) / c.stringWidth(self.value, "Helvetica-Bold", 1))
        c.setFont("Helvetica-Bold", size)
        vw = c.stringWidth(self.value, "Helvetica-Bold", size)
        c.drawString((w - vw) / 2, h / 2 + 2, self.value)

        c.setFillColor(colors.HexColor("#64748b"))
        c.setFont("Helvetica", 7.5)
        lw = c.stringWidth(self.label, "Helvetica", 7.5)
        c.drawString((w - lw) / 2, 12, self.label)


def generate_payroll_report_pdf(
    company_name: str,
    payroll_type: str,
    period_start: date,
    period_end: date,
    generated_at: datetime,
    generated_by: str,
    status: str,
    rows: List[dict],
    pay_date: Optional[date] = None,
    total_gross_pay: Optional[float] = None,
) -> bytes:
    """
    Generate professional payroll report PDF.

    rows keys: employee_name, regular_hours, ot_hours, rate,
               regular_pay, ot_pay, total_pay,
               pay_method (HOURLY | PER_ROOM | SALARIED), payment_method, rooms_cleaned
    """
    buffer = BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=0.55 * inch,
        rightMargin=0.55 * inch,
        topMargin=0.5 * inch,
        bottomMargin=0.7 * inch,
    )
    story = []
    styles = getSampleStyleSheet()

    # Palette (slate / professional — matches admin UI)
    slate_900 = colors.HexColor("#0f172a")
    slate_700 = colors.HexColor("#334155")
    slate_500 = colors.HexColor("#64748b")
    slate_200 = colors.HexColor("#e2e8f0")
    slate_50 = colors.HexColor("#f8fafc")

    period_str = f"{period_start.strftime('%b %d, %Y')} – {period_end.strftime('%b %d, %Y')}"
    pay_date_str = pay_date.strftime("%b %d, %Y") if pay_date else ""
    generated_str = generated_at.strftime("%b %d, %Y · %I:%M %p")
    totals = compute_payroll_report_totals(rows, total_gross_pay)

    # ========== HERO ==========
    story.append(
        HeroBanner(
            company_name=company_name or "Company",
            period_str=period_str,
            payroll_type=payroll_type or "",
            status=status or "Draft",
            pay_date_str=pay_date_str,
        )
    )
    story.append(Spacer(1, 0.18 * inch))

    # ========== META STRIP ==========
    meta_label = ParagraphStyle(
        "MetaLabel",
        parent=styles["Normal"],
        fontSize=7,
        textColor=slate_500,
        fontName="Helvetica",
        leading=9,
    )
    meta_value = ParagraphStyle(
        "MetaValue",
        parent=styles["Normal"],
        fontSize=8.5,
        textColor=slate_900,
        fontName="Helvetica-Bold",
        leading=11,
    )

    meta_table = Table(
        [
            [
                Paragraph("GENERATED", meta_label),
                Paragraph("PREPARED BY", meta_label),
                Paragraph("PAY PERIOD", meta_label),
                Paragraph("PAY DATE", meta_label),
            ],
            [
                Paragraph(sanitize_html(generated_str), meta_value),
                Paragraph(sanitize_html(generated_by or "System"), meta_value),
                Paragraph(sanitize_html(period_str), meta_value),
                Paragraph(sanitize_html(pay_date_str or "—"), meta_value),
            ],
        ],
        colWidths=[1.85 * inch] * 4,
    )
    meta_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), slate_50),
                ("BOX", (0, 0), (-1, -1), 0.6, slate_200),
                ("LINEBELOW", (0, 0), (-1, 0), 0.4, slate_200),
                ("TOPPADDING", (0, 0), (-1, 0), 8),
                ("BOTTOMPADDING", (0, 0), (-1, 0), 4),
                ("TOPPADDING", (0, 1), (-1, 1), 8),
                ("BOTTOMPADDING", (0, 1), (-1, 1), 10),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    story.append(meta_table)
    story.append(Spacer(1, 0.22 * inch))

    # ========== KPI CARDS ==========
    card_w = 1.775 * inch
    gap = 0.1 * inch
    kpi_items = [
        AccentCard(f"${value:,.2f}" if value is not None else "—", label, slate_700, card_w)
        for label, value in totals["kpis"]
    ]
    kpi_row = Table(
        [kpi_items],
        colWidths=[card_w + gap] * 3 + [card_w],
    )
    kpi_row.setStyle(
        TableStyle(
            [
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-2, -1), gap),
                ("RIGHTPADDING", (-1, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    story.append(kpi_row)
    if not totals["balanced"]:
        story.append(Paragraph("Payment totals do not match gross pay. Review this run.", styles["Normal"]))
    story.append(Spacer(1, 12))

    # ========== EMPLOYEE TABLE ==========
    header_cell = ParagraphStyle(
        "Hdr",
        parent=styles["Normal"],
        fontSize=7.5,
        fontName="Helvetica-Bold",
        textColor=colors.HexColor("#e2e8f0"),
        alignment=TA_CENTER,
        leading=9,
    )
    header_left = ParagraphStyle(
        "HdrL",
        parent=header_cell,
        alignment=TA_LEFT,
    )
    cell_left = ParagraphStyle(
        "CellL",
        parent=styles["Normal"],
        fontSize=8,
        fontName="Helvetica",
        textColor=slate_900,
        alignment=TA_LEFT,
        leading=10,
    )
    cell_center = ParagraphStyle(
        "CellC",
        parent=styles["Normal"],
        fontSize=8,
        fontName="Helvetica",
        textColor=slate_700,
        alignment=TA_CENTER,
        leading=10,
    )
    cell_total = ParagraphStyle(
        "CellTot",
        parent=styles["Normal"],
        fontSize=8,
        fontName="Helvetica-Bold",
        textColor=slate_900,
        alignment=TA_CENTER,
        leading=10,
    )
    totals_left = ParagraphStyle(
        "TotL",
        parent=styles["Normal"],
        fontSize=8,
        fontName="Helvetica-Bold",
        textColor=colors.white,
        alignment=TA_LEFT,
        leading=10,
    )
    totals_center = ParagraphStyle(
        "TotC",
        parent=styles["Normal"],
        fontSize=7.5,
        fontName="Helvetica-Bold",
        textColor=colors.white,
        alignment=TA_CENTER,
        leading=10,
    )

    # The last two columns stay aligned even when the basis changes.
    widths = {
        "HOURLY": (1.70, 0.74, 0.56, 0.70, 0.83, 0.77),
        "SALARIED": (3.65, 1.65),
        "PER_ROOM": (1.70, 0.65, 0.95, 1.00, 1.00),
    }
    shared_style = [
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]

    def earnings_row(basis, row):
        name = sanitize_html(str(row.get("employee_name", "")))
        if row.get("vacation_hours"):
            if basis == "HOURLY":
                name += f"<br/>Vacation {row['vacation_hours']:.2f}h · ${row['vacation_pay']:,.2f}"
            elif basis == "SALARIED":
                name += "<br/>Vacation included in salary"
        cells = [Paragraph(name, cell_left)]
        for (key, _), value in zip(EARNINGS_COLUMNS[basis], earnings_values(basis, row)):
            if key == "rooms_cleaned":
                text = f"{value:,}"
            elif key.endswith("_hours"):
                text = f"{value:,.2f}"
            else:
                text = f"${value:,.2f}"
            cells.append(Paragraph(text, cell_center))
        cells.append(Paragraph(f"${row.get('total_pay') or 0:,.2f}", cell_total))
        cells.append(Paragraph(payment_method(row), cell_center))
        return cells

    for basis, group in pay_basis_groups(rows).items():
        label, gross = section_summary(basis, group)
        heading = [Paragraph(label, totals_left), *([""] * len(EARNINGS_COLUMNS[basis])),
                   Paragraph(f"${gross:,.2f}", totals_center), ""]
        headers = [Paragraph("Employee", header_left),
                   *(Paragraph(title, header_cell) for _, title in EARNINGS_COLUMNS[basis]),
                   Paragraph("Gross pay", header_cell), Paragraph("Payment", header_cell)]
        table = Table(
            [heading, headers, *(earnings_row(basis, row) for row in group)],
            colWidths=[width * inch for width in (*widths[basis], 1.05, 1.05)],
            repeatRows=2,
        )
        table.setStyle(TableStyle(shared_style + [
            ("SPAN", (0, 0), (-3, 0)),
            ("BACKGROUND", (0, 0), (-1, 0), slate_900),
            ("BACKGROUND", (0, 1), (-1, 1), slate_700),
            ("ROWBACKGROUNDS", (0, 2), (-1, -1), [colors.white, slate_50]),
            ("LINEBELOW", (0, 2), (-1, -1), 0.4, slate_200),
        ]))
        story.extend([table, Spacer(1, 10)])

    methods = "   ·   ".join(
        f"{method}  ${amount:,.2f}" for method, amount in totals["payment_totals"].items() if amount
    )
    footer_table = Table([[
        Paragraph(methods, totals_left), Paragraph("Total gross pay", totals_center),
        Paragraph(f"${totals['total_gross_pay']:,.2f}", totals_center),
    ]], colWidths=[5.30 * inch, 1.05 * inch, 1.05 * inch])
    footer_table.setStyle(TableStyle(shared_style + [("BACKGROUND", (0, 0), (-1, -1), slate_900)]))
    story.append(footer_table)

    # ========== FOOTER ==========
    def add_footer(canvas_obj, doc_obj):
        canvas_obj.saveState()
        y = 0.42 * inch

        canvas_obj.setStrokeColor(slate_200)
        canvas_obj.setLineWidth(0.8)
        canvas_obj.line(0.55 * inch, y + 14, 8.0 * inch, y + 14)

        canvas_obj.setFillColor(slate_500)
        canvas_obj.setFont("Helvetica", 7)
        canvas_obj.drawString(
            0.55 * inch,
            y,
            "Confidential · For internal payroll use only",
        )

        canvas_obj.setFont("Helvetica", 7)
        brand = "ClockInn Pro"
        canvas_obj.drawCentredString(4.25 * inch, y, brand)

        page_text = f"Page {canvas_obj.getPageNumber()}"
        tw = canvas_obj.stringWidth(page_text, "Helvetica", 7)
        canvas_obj.drawString(8.0 * inch - tw, y, page_text)
        canvas_obj.restoreState()

    doc.build(story, onFirstPage=add_footer, onLaterPages=add_footer)
    buffer.seek(0)
    return buffer.read()
