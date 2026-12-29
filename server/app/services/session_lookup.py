"""Resolve signed refresh credentials without locking a user's session history."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import verify_password
from app.models.session import Session

# Argon2 is CPU and memory intensive. Keep the server loop responsive and
# bound concurrent memory use even when many employees arrive together.
_hash_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="auth-hash")


async def run_hash(fn, *args):
    return await asyncio.get_running_loop().run_in_executor(_hash_worker, fn, *args)


async def find_session(db: AsyncSession, token: str, payload: dict, *, lock=False):
    """Call only after JWT verification. A session id never replaces hash verification."""
    if payload.get("type") != "refresh" or "company_id" not in payload:
        return None
    try:
        uid = UUID(str(payload["sub"]))
        cid = UUID(str(payload["company_id"])) if payload["company_id"] is not None else None
        sid = UUID(str(payload["sid"])) if "sid" in payload else None
    except (KeyError, ValueError):
        return None

    filters = [
        Session.user_id == uid, Session.company_id == cid,
        Session.revoked_at.is_(None), Session.expires_at > datetime.utcnow(),
    ]
    query = select(Session.id, Session.refresh_token_hash).where(*filters)
    if sid is not None:
        query = query.where(Session.id == sid)
    else:
        # Older signed cookies acquire sid on their next successful rotation.
        query = query.order_by(Session.last_used_at.desc().nullslast(), Session.created_at.desc())

    for candidate_id, stored in (await db.execute(query)).all():
        if not await run_hash(verify_password, token, stored):
            continue
        # Recheck the old hash and revocation after verification. A concurrent
        # rotation cannot be overwritten, even if it committed during verification.
        matched = select(Session).where(
            *filters, Session.id == candidate_id, Session.refresh_token_hash == stored,
            Session.expires_at > datetime.utcnow(),
        ).execution_options(populate_existing=True)
        if lock:
            matched = matched.with_for_update()
        return (await db.execute(matched)).scalar_one_or_none()
    return None
