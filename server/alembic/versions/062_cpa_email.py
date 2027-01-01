"""Private CPA email preferences and encrypted Gmail grants per admin."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "062_cpa_email"
down_revision = "061_payroll_only"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cpa_email_settings",
        sa.Column("company_id", UUID(as_uuid=True), sa.ForeignKey("companies.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("sender", sa.String(320)),
        sa.Column("encrypted_token", sa.Text()),
        sa.Column("recipient", sa.String(320)),
        sa.Column("recipient_name", sa.String(120)),
        sa.Column("template", sa.Text()),
    )
    op.execute("ALTER TABLE cpa_email_settings ENABLE ROW LEVEL SECURITY")


def downgrade():
    op.drop_table("cpa_email_settings")
