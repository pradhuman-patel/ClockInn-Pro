"""Support a fixed salary per payroll period."""
from alembic import op

revision = "060_salaried_pay"
down_revision = "059_payment_method"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TYPE paymethod ADD VALUE IF NOT EXISTS 'SALARIED'")


def downgrade():
    # Never reinterpret a salary as an hourly rate on rollback.
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM users WHERE pay_method::text = 'SALARIED') THEN
                RAISE EXCEPTION 'Change salaried employees to another pay basis before downgrading';
            END IF;
        END $$;
    """)
    op.execute("ALTER TYPE paymethod RENAME TO paymethod_with_salary")
    op.execute("CREATE TYPE paymethod AS ENUM ('HOURLY', 'PER_ROOM')")
    op.execute("ALTER TABLE users ALTER COLUMN pay_method DROP DEFAULT")
    op.execute("ALTER TABLE users ALTER COLUMN pay_method TYPE paymethod USING pay_method::text::paymethod")
    op.execute("ALTER TABLE users ALTER COLUMN pay_method SET DEFAULT 'HOURLY'")
    op.execute("DROP TYPE paymethod_with_salary")
