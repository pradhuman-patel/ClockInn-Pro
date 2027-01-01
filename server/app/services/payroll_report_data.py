"""Shared data for a single payroll run's PDF and Excel reports."""
from decimal import Decimal, ROUND_HALF_UP


PAYMENT_METHODS = ("Cash", "Check", "Direct Deposit", "Unassigned")
PAY_BASES = {"HOURLY": "Hourly", "SALARIED": "Salaried", "PER_ROOM": "Per room"}

# Both reports show these fields between the employee and gross/payment columns.
EARNINGS_COLUMNS = {
    "HOURLY": (
        ("regular_hours", "Regular hrs"), ("ot_hours", "OT hrs"), ("rate", "Rate"),
        ("regular_pay", "Regular pay"), ("ot_pay", "OT pay"),
    ),
    "SALARIED": (("rate", "Base salary"),),
    "PER_ROOM": (
        ("rooms_cleaned", "Rooms"), ("rate", "Rate / room"),
        ("regular_pay", "Room pay"), ("vacation_pay", "Vacation pay"),
    ),
}


def pay_basis(row):
    """Use the saved pay basis. Older runs without one were hourly."""
    basis = str(row.get("pay_method") or "").upper()
    return basis if basis in PAY_BASES else "HOURLY"


def pay_basis_groups(rows):
    groups = {basis: [] for basis in PAY_BASES}
    for row in rows:
        groups[pay_basis(row)].append(row)
    return {
        basis: sorted(group, key=lambda row: str(row.get("employee_name", "")).casefold())
        for basis, group in groups.items() if group
    }


def include_in_payroll_export(item) -> bool:
    """Omit empty roster rows using only the saved run, never live attendance."""
    details = item.details_json or {}
    # A zero rate can mask real work. Salary, leave and manual hours can
    # also be payable without any punches.
    return bool(
        item.total_pay_cents
        or item.regular_minutes
        or item.overtime_minutes
        or details.get("vacation_minutes")
        or details.get("rooms_cleaned")
        or details.get("time_entry_ids")
        or details.get("exceptions")
    )


def payment_method(row):
    method = row.get("payment_method")
    return method if method in PAYMENT_METHODS else "Unassigned"


def payment_groups(rows):
    """Keep the earnings report order on each payment list."""
    grouped = {method: [] for method in PAYMENT_METHODS}
    for row in rows:
        grouped[payment_method(row)].append(row)
    return {method: group for method, group in grouped.items() if group}


def _money(value):
    return Decimal(str(value or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _row_rooms(row):
    try:
        return int(row.get("rooms_cleaned") or 0)
    except (TypeError, ValueError):
        return 0


def earnings_values(basis, row):
    for key, _ in EARNINGS_COLUMNS[basis]:
        if key == "rooms_cleaned":
            yield _row_rooms(row)
        elif key.endswith("_hours"):
            yield float(row.get(key) or 0)
        else:
            yield _money(row.get(key))


def section_summary(basis, group):
    totals = compute_payroll_report_totals(group)
    label = PAY_BASES[basis]
    if basis == "HOURLY":
        label += f"  ·  {totals['total_regular_hours']:,.2f} regular hrs  ·  {totals['total_ot_hours']:,.2f} OT hrs"
    elif basis == "PER_ROOM":
        label += f"  ·  {totals['total_rooms']:,} rooms"
    return label, totals["total_gross_pay"]


def compute_payroll_report_totals(rows, total_gross_pay=None):
    """Match the run summary, rounding only the final average to a cent."""
    employees = {row["employee_id"] for row in rows if row.get("employee_id")}
    count = len(employees) + sum(1 for row in rows if not row.get("employee_id"))
    amounts = dict.fromkeys(PAYMENT_METHODS, Decimal(0))
    for row in rows:
        amounts[payment_method(row)] += _money(row.get("total_pay"))
    allocated = sum(amounts.values())
    gross = allocated if total_gross_pay is None else _money(total_gross_pay)
    hourly = [row for row in rows if pay_basis(row) == "HOURLY"]
    per_room = [row for row in rows if pay_basis(row) == "PER_ROOM"]
    return {
        "employee_count": count,
        "total_regular_hours": sum(float(row.get("regular_hours") or 0) for row in hourly),
        "total_ot_hours": sum(float(row.get("ot_hours") or 0) for row in hourly),
        "total_rooms": sum(_row_rooms(row) for row in per_room),
        "total_regular_pay": sum(_money(row.get("regular_pay")) for row in rows),
        "total_ot_pay": sum(_money(row.get("ot_pay")) for row in rows),
        "total_gross_pay": gross,
        "has_per_room": bool(per_room),
        "payment_totals": amounts,
        "balanced": allocated == gross,
        "kpis": (
            ("Gross pay", gross),
            ("Avg. per employee", _money(gross / count) if count else None),
            ("Cash pay", amounts["Cash"] if allocated == gross else None),
            ("Check pay", amounts["Check"] if allocated == gross else None),
        ),
    }
