"""Estimate company-owned data in one grouped read, independent of company count."""
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.permission import DEFAULT_COMPANY_ID

# Only fixed application table names enter SQL. Never infer ownership from an
# email, filename, or slug. Global permissions and delivery logs are shared.
_COMPANY_TABLES = (
    "audit_logs", "cash_drawer_audit", "cash_drawer_sessions", "cpa_email_settings",
    "housekeeping_sheets", "leave_requests", "payroll_line_items", "payroll_runs",
    "rooms", "sessions", "shift_templates", "shifts",
    "support_tickets", "time_entries", "user_permission_overrides", "users",
)
_PARTS = [
    f"SELECT r.company_id, sum(pg_column_size(r)) AS bytes "
    f"FROM public.{table} r GROUP BY r.company_id"
    for table in _COMPANY_TABLES
]
_PARTS.extend([
    """SELECT s.company_id, sum(pg_column_size(i))
       FROM public.housekeeping_sheet_items i
       JOIN public.housekeeping_sheets s ON s.id = i.sheet_id GROUP BY s.company_id""",
    """SELECT p.company_id, sum(pg_column_size(a))
       FROM public.payroll_adjustments a
       JOIN public.payroll_runs p ON p.id = a.payroll_run_id GROUP BY p.company_id""",
    """SELECT t.company_id, sum(pg_column_size(n))
       FROM public.punch_notifications n
       JOIN public.time_entries t ON t.id = n.entry_id GROUP BY t.company_id""",
    # Measure the image column directly to include externally stored TOAST data.
    """SELECT u.company_id, sum(pg_column_size(a.data_url) + pg_column_size(a.user_id)
                              + coalesce(pg_column_size(a.updated_at), 0))
       FROM public.user_avatars a
       JOIN public.users u ON u.id = a.user_id GROUP BY u.company_id""",
])


def _company_usage(include_role_permissions: bool):
    parts = _PARTS.copy()
    if include_role_permissions:
        parts.append("SELECT r.company_id, sum(pg_column_size(r)) "
                     "FROM public.role_permissions r GROUP BY r.company_id")
    return text(f"""
        WITH parts AS ({" UNION ALL ".join(parts)}),
        totals AS (SELECT company_id, sum(bytes) AS bytes FROM parts GROUP BY company_id)
        SELECT c.name, c.slug, (pg_column_size(c) + coalesce(t.bytes, 0))::bigint AS data_bytes
        FROM public.companies c LEFT JOIN totals t ON t.company_id = c.id
        WHERE c.id <> :system_id
        ORDER BY data_bytes DESC, c.name, c.slug
    """)


async def company_storage(db: AsyncSession) -> list[dict] | None:
    try:
        async with db.begin_nested():
            # Bound the scan and keep the project totals usable on timeout.
            await db.execute(text("SET LOCAL statement_timeout = '2500ms'"))
            # Some installations only have per-user permission overrides.
            permissions = await db.execute(text("SELECT to_regclass('public.role_permissions') IS NOT NULL"))
            rows = await db.execute(_company_usage(permissions.scalar_one()), {"system_id": DEFAULT_COMPANY_ID})
            return [dict(row) for row in rows.mappings()]
    except SQLAlchemyError:
        return None
