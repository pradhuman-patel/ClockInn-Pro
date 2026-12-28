"""Exercise real drawer operations inside a rollback-only test transaction."""
import uuid
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import engine
from app.models.cash_drawer import CashDrawerSession
from app.models.company import Company
from app.models.time_entry import TimeEntry
from app.models.user import User, UserRole
from app.services.marketplace_service import (
    update_marketplace_cart, clear_marketplace_cart, finalize_marketplace_cart,
    get_marketplace_state,
)


@pytest.mark.skipif(not engine.url.database.startswith(("clockinn_test", "clockinn_validation_")),
                    reason="Requires isolated test database")
async def test_marketplace_checkout():
    cid, uid, entry = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    now = datetime.now(timezone.utc)
    try:
        async with engine.connect() as conn:
            await conn.begin()
            async with AsyncSession(bind=conn, expire_on_commit=False, join_transaction_mode="create_savepoint") as db:
                db.add(Company(id=cid, slug=cid.hex, name="Test", settings_json={
                    "cash_drawer_enabled": True, "marketplace_enabled": True,
                    "marketplace_items": [{"id": "water", "label": "Water", "price_cents": 150}],
                }))
                await db.flush()
                user = User(id=uid, company_id=cid, name="Front desk", role=UserRole.FRONTDESK,
                            email=f"{uid}@example.org", password_hash="unused")
                db.add(user)
                await db.flush()
                db.add(TimeEntry(id=entry, company_id=cid, employee_id=uid, clock_in_at=now))
                await db.flush()
                db.add(CashDrawerSession(company_id=cid, employee_id=uid, time_entry_id=entry,
                                         start_cash_cents=20000, start_counted_at=now))
                await db.commit()
                state = await update_marketplace_cart(db, user, "water", delta=2)
                assert state["cart_total_cents"] == 300
                state = await update_marketplace_cart(db, user, "water", delta=-1)
                assert state["cart_total_cents"] == 150
                assert not (await clear_marketplace_cart(db, user))["cart"]
                for cash, card in [(150, 0), (0, 150), (125, 325)]:
                    await update_marketplace_cart(db, user, "water", delta=(cash + card) // 150)
                    with pytest.raises(HTTPException) as invalid:
                        await finalize_marketplace_cart(db, user, cash_cents=cash+1, card_cents=card)
                    assert invalid.value.status_code == 400
                    state = await finalize_marketplace_cart(db, user, cash_cents=cash, card_cents=card)
                    assert not state["cart"]
                state = await get_marketplace_state(db, user)
                assert (state["total_cents"], state["cash_cents"], state["card_cents"]) == (750, 275, 475)
            await conn.rollback()
    finally:
        await engine.dispose()
