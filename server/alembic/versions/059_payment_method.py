"""Employee disbursement preference. Existing preferences are unknown."""
import sqlalchemy as sa
from alembic import op

revision = "059_payment_method"
down_revision = "058_session_mfa"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("payment_method", sa.String(20), nullable=True))
    op.create_check_constraint("valid_payment_method", "users",
                               "payment_method IN ('Cash','Check','Direct Deposit')")


def downgrade():
    op.drop_constraint("valid_payment_method", "users", type_="check")
    op.drop_column("users", "payment_method")
