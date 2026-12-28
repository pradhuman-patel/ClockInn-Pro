from sqlalchemy import update, func

from app.models.session import Session


def security_event(db, user, action):
    import logging
    from app.models.audit_log import AuditLog
    if user.company_id:
        db.add(AuditLog(company_id=user.company_id, actor_user_id=user.id, action=action,
                        entity_type="user", entity_id=user.id))
    else:
        logging.getLogger(__name__).info("%s user_id=%s", action, user.id)


async def invalidate_credentials(db, user):
    """Run in the same transaction as a password replacement."""
    security_event(db, user, "auth.sessions_revoked")
    user.pending_email = user.pending_email_hash = user.pending_email_expires = None
    user.password_reset_otp_hash = user.password_reset_otp_expires_at = None
    await db.execute(update(Session).where(
        Session.user_id == user.id, Session.revoked_at.is_(None)
    ).values(revoked_at=func.now()))
