from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.developer import get_developer_storage
from app.core.config import settings
from app.core.database import engine
from app.services.company_storage import company_storage


@pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                    reason="Requires a separate test database")
async def test_database_measurement():
    try:
        async with AsyncSession(engine) as db:
            with patch.object(settings, "DATABASE_DISK_CAPACITY_GB", 12):
                data = await get_developer_storage(None, db)
            assert data["database_bytes"] > 0
            assert data["disk_capacity_gb"] == 12
            assert data["disk_included_gb"] is None
            assert not data["has_file_storage"]
            assert await db.scalar(text("SELECT 1")) == 1
    finally:
        await engine.dispose()


@pytest.mark.parametrize("visible,stored", [(True, 0), (True, 4521), (True, None), (False, None)])
async def test_file_measurement(visible, stored):
    db = MagicMock()
    db.execute = AsyncMock(return_value=MagicMock())
    db.scalar = AsyncMock(side_effect=[22981779, visible, stored])
    with patch.object(settings, "DATABASE_URL", "postgresql://test.pooler.supabase.com/postgres"), \
            patch.object(settings, "SUPABASE_INCLUDED_DISK_GB", 8), \
            patch.object(settings, "SUPABASE_INCLUDED_FILES_GB", 100):
        data = await get_developer_storage(None, db)
    assert data["disk_included_gb"] == 8
    assert data["files_included_gb"] == 100
    assert data["file_bytes"] == stored
    assert data["database_bytes"] == 22981779
    assert db.scalar.await_count == (3 if visible else 2)


@pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                    reason="Requires a separate test database")
async def test_company_usage_isolated_and_includes_indirect_data():
    from uuid import uuid4
    from app.models import Company, User, UserAvatar

    try:
        async with AsyncSession(engine) as db:
            a, b = [Company(id=uuid4(), slug=uuid4().hex, name="Same name") for _ in range(2)]
            db.add_all([a, b])
            await db.flush()

            async def measure():
                rows = await company_storage(db)
                assert rows and all(set(r) == {"slug", "name", "data_bytes"} for r in rows)
                sizes = [r["data_bytes"] for r in rows]
                assert sizes == sorted(sizes, reverse=True)
                return {r["slug"]: r["data_bytes"] for r in rows}

            initial = await measure()
            assert initial[a.slug] > 0 and initial[b.slug] > 0
            employee = User(id=uuid4(), company_id=a.id, name="Test", email=f"{uuid4()}@example.org",
                            password_hash="unused")
            db.add(employee)
            await db.flush()
            staff = await measure()
            assert staff[a.slug] > initial[a.slug] and staff[b.slug] == initial[b.slug]
            db.add(UserAvatar(user_id=employee.id, data_url="".join(uuid4().hex for _ in range(256))))
            await db.flush()
            avatars = await measure()
            assert avatars[a.slug] > staff[a.slug] + 2048 and avatars[b.slug] == initial[b.slug]
    finally:
        await engine.dispose()


async def test_unavailable_breakdown_preserves_database_totals():
    from sqlalchemy.exc import SQLAlchemyError
    db = MagicMock()
    db.scalar = AsyncMock(return_value=500)
    db.execute = AsyncMock(side_effect=SQLAlchemyError("unavailable"))
    with patch.object(settings, "DATABASE_URL", "postgresql://localhost/test"):
        data = await get_developer_storage(None, db)
    assert data["database_bytes"] == 500 and data["companies"] is None
