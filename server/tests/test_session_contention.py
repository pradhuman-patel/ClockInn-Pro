"""Regression coverage for session lock convoys and stalled connection setup."""
import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, select

from app.core.database import AsyncSessionLocal, engine
from app.core.security import create_refresh_token, decode_token, get_password_hash, verify_password
from app.models.session import Session
from app.models.user import User, UserRole
from app.services.auth_service import _prepare_auth_transaction, logout, refresh_access_token
from app.services.session_lookup import find_session


async def test_initial_timeout_retries_once():
    db = Mock(in_transaction=Mock(return_value=False), rollback=AsyncMock(),
              execute=AsyncMock(side_effect=[TimeoutError(), None]))
    await _prepare_auth_transaction(db)
    assert db.execute.await_count == 2
    db.rollback.assert_awaited_once()
    db.execute = AsyncMock(side_effect=TimeoutError())
    with pytest.raises(HTTPException) as busy:
        await _prepare_auth_transaction(db)
    assert busy.value.status_code == 503 and db.execute.await_count == 2


@pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                    reason="Only run against an isolated test database")
async def test_session_history_and_independent_device_locks():
    uid, first, other = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    now = datetime.now(timezone.utc)
    claims = {"sub": str(uid), "company_id": None, "session_start": int(now.timestamp())}
    legacy = create_refresh_token(claims)
    second = create_refresh_token({**claims, "sid": str(other)})
    try:
        async with AsyncSessionLocal.begin() as db:
            db.add(User(id=uid, name="Test", role=UserRole.DEVELOPER,
                        email=f"{uid}@example.org", password_hash=get_password_hash("test-only")))
            await db.flush()
            for sid, token in [(other, second), (first, legacy)]:
                db.add(Session(id=sid, user_id=uid, expires_at=now + timedelta(days=1),
                               last_used_at=now if sid == first else now - timedelta(hours=1),
                               mfa_verified_at=now, refresh_token_hash=get_password_hash(token)))
            for _ in range(326):
                db.add(Session(user_id=uid, expires_at=now - timedelta(days=1),
                               refresh_token_hash=str(uuid.uuid4()), last_used_at=now + timedelta(seconds=1)))

        async with AsyncSessionLocal() as held, AsyncSessionLocal() as db:
            await held.execute(select(Session).where(Session.id == other).with_for_update())
            with patch("app.services.session_lookup.verify_password", wraps=verify_password) as check:
                _, rotated = await asyncio.wait_for(refresh_access_token(db, legacy), 3)
                assert check.call_count == 1
                assert decode_token(rotated)["sid"] == str(first)
                assert await find_session(db, second, {**claims, "type": "refresh", "sid": str(first)}) is None
                check.reset_mock()
                await asyncio.wait_for(logout(db, rotated), 3)
                assert check.call_count == 1
            assert (await db.get(Session, first)).revoked_at is not None
            assert (await db.get(Session, other)).revoked_at is None
        async with AsyncSessionLocal() as db:
            _, fresh = await refresh_access_token(db, second)
            assert decode_token(fresh)["sid"] == str(other)
            with pytest.raises(HTTPException) as replay:
                await refresh_access_token(db, second)
            assert replay.value.status_code == 401
            assert (await db.get(Session, other)).revoked_at is not None
    finally:
        async with AsyncSessionLocal.begin() as db:
            await db.execute(delete(Session).where(Session.user_id == uid))
            await db.execute(delete(User).where(User.id == uid))
        await engine.dispose()
