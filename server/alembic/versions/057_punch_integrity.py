"""Guard open shifts, record punch context, queue mail and stage email changes."""
from alembic import op
import sqlalchemy as sa

revision = "057_punch_integrity"
down_revision = "056_housekeeping_sheet_kind"
branch_labels = None
depends_on = None


def upgrade():
    if not op.get_context().as_sql and op.get_bind().scalar(sa.text("""
        SELECT EXISTS (SELECT 1 FROM time_entries WHERE clock_out_at IS NULL
        GROUP BY company_id, employee_id HAVING count(*) > 1)
    """)):
        raise RuntimeError("Duplicate open shifts found. Review attendance before applying 057.")
    op.create_index("uq_open_employee_shift", "time_entries", ["company_id", "employee_id"],
                    unique=True, postgresql_where=sa.text("clock_out_at IS NULL"))
    for side in ("in", "out"):
        op.add_column("time_entries", sa.Column(f"clock_{side}_accuracy", sa.Float()))
        op.add_column("time_entries", sa.Column(f"clock_{side}_captured_at", sa.DateTime(timezone=True)))
        op.add_column("time_entries", sa.Column(f"clock_{side}_request", sa.UUID()))
        op.create_index(f"ix_clock_{side}_request", "time_entries", [f"clock_{side}_request"],
                        postgresql_where=sa.text(f"clock_{side}_request IS NOT NULL"))
    op.add_column("users", sa.Column("pending_email", sa.String(255)))
    op.add_column("users", sa.Column("pending_email_hash", sa.String(255)))
    op.add_column("users", sa.Column("pending_email_expires", sa.DateTime(timezone=True)))
    op.add_column("users", sa.Column("pending_email_attempts", sa.Integer()))
    op.create_table("punch_notifications",
        sa.Column("entry_id", sa.UUID(), sa.ForeignKey("time_entries.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("closed", sa.Boolean(), primary_key=True),
        sa.Column("recipient_id", sa.UUID(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("due", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.execute("ALTER TABLE punch_notifications ENABLE ROW LEVEL SECURITY")


def downgrade():
    op.drop_table("punch_notifications")
    for col in ("pending_email", "pending_email_hash", "pending_email_expires", "pending_email_attempts"):
        op.drop_column("users", col)
    for side in ("in", "out"):
        for suffix in ("accuracy", "captured_at", "request"):
            op.drop_column("time_entries", f"clock_{side}_{suffix}")
    op.drop_index("uq_open_employee_shift", table_name="time_entries")
