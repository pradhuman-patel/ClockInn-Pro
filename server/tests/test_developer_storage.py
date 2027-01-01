from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.developer import get_developer_storage
from app.core.config import settings
from app.core.database import engine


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
