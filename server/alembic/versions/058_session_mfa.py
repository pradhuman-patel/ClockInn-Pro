"""Private encrypted authenticator state and per-session MFA assurance."""
from alembic import op
import sqlalchemy as sa

revision = "058_session_mfa"
down_revision = "057_punch_integrity"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("mfa_state", sa.Text()))
    op.add_column("sessions", sa.Column("mfa_verified_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("sessions", "mfa_verified_at")
    op.drop_column("users", "mfa_state")
