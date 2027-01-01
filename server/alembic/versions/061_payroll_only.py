"""Allow employees without a login, keeping credentials mandatory for accounts."""
from alembic import op
import sqlalchemy as sa

revision = "061_payroll_only"
down_revision = "060_salaried_pay"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("payroll_only", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.alter_column("users", "email", nullable=True)
    op.alter_column("users", "password_hash", nullable=True)
    op.create_check_constraint(
        "ck_users_payroll_only", "users",
        "(NOT payroll_only AND email IS NOT NULL AND password_hash IS NOT NULL) OR "
        "(payroll_only AND role NOT IN ('ADMIN', 'DEVELOPER') AND email IS NULL "
        "AND password_hash IS NULL AND pin_hash IS NULL AND password_setup_token_hash IS NULL "
        "AND password_reset_otp_hash IS NULL AND pending_email IS NULL AND mfa_state IS NULL)",
    )


def downgrade():
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM users WHERE payroll_only) THEN
                RAISE EXCEPTION 'Cannot downgrade while payroll-only employees exist';
            END IF;
        END $$;
    """)
    op.drop_constraint("ck_users_payroll_only", "users", type_="check")
    op.alter_column("users", "email", nullable=False)
    op.alter_column("users", "password_hash", nullable=False)
    op.drop_column("users", "payroll_only")
