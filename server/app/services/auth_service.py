from datetime import datetime, timedelta
from typing import Optional
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, text, update
from sqlalchemy.exc import DBAPIError, TimeoutError as PoolTimeout
import asyncio
from app.services.session_lookup import find_session, run_hash
from fastapi import HTTPException, status
import logging

logger = logging.getLogger(__name__)

from app.models.user import User, UserRole, UserStatus
from app.models.company import Company
from app.models.session import Session
from app.core.security import (
    get_password_hash,
    verify_password,
    create_access_token,
    create_refresh_token,
    decode_token,
    normalize_email,
    validate_password_strength,
    get_pin_hash,
    DUMMY_PASSWORD_HASH_FOR_TIMING,
    jwt_company_id_claim,
)
from app.core.login_attempts import is_locked_out, record_failed_attempt, clear_attempts
from app.core.slug import generate_unique_slug
from app.core.config import settings
from app.core.permissions import ROLE_PERMISSIONS
from app.schemas.auth import RegisterCompanyRequest, LoginRequest
import uuid


async def _prepare_auth_transaction(db: AsyncSession) -> None:
    """Only retry an initial checkout. Never replay a login, MFA check or commit."""
    existing = db.in_transaction()
    for attempt in range(2):
        try:
            await asyncio.wait_for(db.execute(text("SET LOCAL lock_timeout = '4s'")), timeout=6)
            return
        except (OSError, TimeoutError, PoolTimeout, DBAPIError) as exc:
            if existing or (isinstance(exc, DBAPIError) and not exc.connection_invalidated):
                raise
            await db.rollback()
            if attempt or isinstance(exc, PoolTimeout):
                logger.warning("Auth database unavailable (%s)", type(exc).__name__)
                raise HTTPException(503, "Login service temporarily unavailable. Try again shortly.",
                                    headers={"Retry-After": "5"}) from exc
            logger.warning("Retrying initial auth connection (%s)", type(exc).__name__)
            await asyncio.sleep(0.2)


async def register_company(
    db: AsyncSession,
    request: RegisterCompanyRequest,
) -> tuple[User, str, str]:
    """Register a new company and create the first admin user."""
    # Validate password strength
    is_valid, error_msg = validate_password_strength(request.admin_password)
    if not is_valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=error_msg,
        )
    
    # Normalize email
    normalized_email = normalize_email(request.admin_email)
    
    # Check if email already exists (globally unique across the platform)
    result = await db.execute(
        select(User).where(User.email == normalized_email)
    )
    existing_user = result.scalar_one_or_none()
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already in use on the platform.",
        )
    
    # Generate unique slug for company
    slug = await generate_unique_slug(db, request.company_name)
    
    # Create company
    company = Company(
        id=uuid.uuid4(),
        name=request.company_name,
        slug=slug,
        settings_json={},
        kiosk_enabled=True,  # Default to enabled
    )
    db.add(company)
    await db.flush()
    
    # Create admin user
    user = User(
        id=uuid.uuid4(),
        company_id=company.id,
        role=UserRole.ADMIN,
        name=request.admin_name,
        email=normalized_email,
        password_hash=await run_hash(get_password_hash, request.admin_password),
        status=UserStatus.ACTIVE,
    )
    db.add(user)
    await db.flush()
    
    if settings.REQUIRE_PRIVILEGED_MFA:
        await db.commit()
        return user, "", ""

    # Create session with refresh token (session_start for sliding + absolute max)
    now_ts = datetime.utcnow()
    session_id = uuid.uuid4()
    refresh_token = create_refresh_token({
        "sid": str(session_id),
        "sub": str(user.id),
        "company_id": jwt_company_id_claim(company.id),
        "session_start": int(now_ts.timestamp()),
    })
    refresh_token_hash = await run_hash(get_password_hash, refresh_token)
    
    session = Session(
        id=session_id,
        user_id=user.id,
        company_id=company.id,
        refresh_token_hash=refresh_token_hash,
        expires_at=datetime.utcnow() + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
    )
    db.add(session)

    await db.commit()
    await db.refresh(user)

    # Send verification PIN after registration
    try:
        from app.services.verification_service import send_verification_pin
        sent, reason = await send_verification_pin(db, user)
        if not sent:
            logger.warning("Verification PIN not sent after registration: %s", reason)
    except Exception as e:
        logger.error(f"Failed to send verification PIN after registration: {e}")
        # Don't fail registration if email sending fails
    
    access_token = create_access_token({
        "sid": str(session.id),
        "sub": str(user.id),
        "company_id": jwt_company_id_claim(company.id),
        "role": user.role.value,
        "permissions": sorted(list(ROLE_PERMISSIONS.get(user.role, set()))),
    })
    
    return user, access_token, refresh_token


async def login(
    db: AsyncSession,
    request: LoginRequest,
    ip: Optional[str] = None,
    user_agent: Optional[str] = None,
) -> tuple[User, str, str]:
    """Authenticate user and create session."""
    normalized_email = normalize_email(request.email)

    # Rate limiting: check lockout before any password check
    locked, lockout_until = await is_locked_out(normalized_email, client_ip=ip)
    if locked and lockout_until:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={
                "error": "TOO_MANY_LOGIN_ATTEMPTS",
                "message": "Too many failed login attempts. Please try again later.",
            },
        )
    
    await _prepare_auth_transaction(db)
    # Serialize MFA and password changes without blocking foreign key checks.
    result = await db.execute(
        select(User).where(User.email == normalized_email).limit(1).with_for_update(key_share=True)
    )
    user = result.scalar_one_or_none()
    
    # Security: Always verify password even if user doesn't exist to prevent email enumeration
    # This prevents attackers from determining if an email exists by timing differences
    if not user:
        # Verify against a dummy hash to maintain constant-time operation
        # This prevents timing attacks that could reveal if email exists
        await run_hash(verify_password, request.password, DUMMY_PASSWORD_HASH_FOR_TIMING)
        await record_failed_attempt(normalized_email, client_ip=ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    
    if not await run_hash(verify_password, request.password, user.password_hash):
        await record_failed_attempt(normalized_email, client_ip=ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    # Pending password-setup invite: block login until the email link is used
    if user.password_setup_token_hash:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "error": "PASSWORD_SETUP_REQUIRED",
                "message": "Please set your password using the secure link sent to your email before logging in.",
            },
        )

    # Success: clear rate-limit state for this email
    await clear_attempts(normalized_email, client_ip=ip)

    if user.status != UserStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your account has been deactivated. Please contact your administrator.",
        )
    
    from app.services.mfa import required, verify_login
    needs_mfa = await required(db, user)
    if needs_mfa:
        await verify_login(db, user, request)

    # Check verification status and update if needed (but still allow login so they can verify)
    from app.services.verification_service import check_verification_required_for_user
    if await check_verification_required_for_user(db, user):
        user.verification_required = True
        db.add(user)
        await db.flush()
        # Do NOT block login: return tokens so user can open verify-email page and request PIN

    # Update last login
    user.last_login_at = datetime.utcnow()
    await db.flush()
    
    # Create session with refresh token (session_start for sliding + absolute max)
    now_ts = datetime.utcnow()
    session_id = uuid.uuid4()
    refresh_token = create_refresh_token({
        "sid": str(session_id),
        "sub": str(user.id),
        "company_id": jwt_company_id_claim(user.company_id),
        "session_start": int(now_ts.timestamp()),
    })
    from passlib.context import CryptContext
    from app.core.device_label import device_label_from_ua
    token_context = CryptContext(schemes=["argon2"], deprecated="auto")
    refresh_token_hash = token_context.hash(refresh_token)
    
    now = datetime.utcnow()
    session = Session(
        id=session_id,
        user_id=user.id,
        company_id=user.company_id,
        refresh_token_hash=refresh_token_hash,
        mfa_verified_at=now if needs_mfa else None,
        expires_at=now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
        ip=ip,
        user_agent=user_agent,
        device_label=device_label_from_ua(user_agent),
        last_used_at=now,
    )
    db.add(session)
    
    await db.commit()
    await db.refresh(user)
    
    access_token = create_access_token({
        "sid": str(session.id),
        "sub": str(user.id),
        "company_id": jwt_company_id_claim(user.company_id),
        "role": user.role.value,
        "permissions": sorted(list(ROLE_PERMISSIONS.get(user.role, set()))),
    })
    
    return user, access_token, refresh_token


async def refresh_access_token(
    db: AsyncSession,
    refresh_token: str,
    ip: Optional[str] = None,
    user_agent: Optional[str] = None,
) -> tuple[str, str]:
    """Refresh access token and rotate refresh token."""
    payload = decode_token(refresh_token)
    
    if payload is None or payload.get("type") != "refresh":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid refresh token",
        )
    
    user_id = payload.get("sub")
    # company_id may be null for DEVELOPER tokens — always present as a claim
    if "company_id" not in payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token payload",
        )
    company_id = payload.get("company_id")
    
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token payload",
        )
    
    await _prepare_auth_transaction(db)
    matching_session = await find_session(db, refresh_token, payload, lock=True)
    if not matching_session:
        # Preserve the reuse policy. Only the exceptional replay path touches
        # other sessions, and it does so in one statement.
        await db.execute(update(Session).where(
            Session.user_id == uuid.UUID(user_id),
            Session.company_id == (uuid.UUID(str(company_id)) if company_id is not None else None),
            Session.revoked_at.is_(None),
            Session.expires_at > datetime.utcnow(),
        ).values(revoked_at=datetime.utcnow()))
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or reused refresh token. All sessions revoked.",
        )

    # Get user
    result = await db.execute(
        select(User).where(User.id == uuid.UUID(user_id), User.payroll_only.is_(False))
    )
    user = result.scalar_one_or_none()
    
    if not user or user.status != UserStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found or inactive",
        )
    
    from app.services.mfa import required
    if await required(db, user) and not matching_session.mfa_verified_at:
        raise HTTPException(401, "Sign in again with your authenticator.")

    # Create new session with new refresh token (keep same session_start for absolute max)
    session_start = payload.get("session_start")
    if session_start is None:
        # Old token without session_start: approximate from exp
        exp = payload.get("exp")
        if exp is not None:
            session_start = int(exp) - (settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400)
        else:
            session_start = int(datetime.utcnow().timestamp())

    now_ts = datetime.utcnow().timestamp()
    if (now_ts - session_start) > (settings.REFRESH_TOKEN_ABSOLUTE_MAX_DAYS * 86400):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please log in again.",
        )

    new_refresh_token = create_refresh_token({
        "sid": str(matching_session.id),
        "sub": str(user.id),
        "company_id": jwt_company_id_claim(user.company_id),
        "session_start": session_start,
    })
    new_refresh_token_hash = await run_hash(get_password_hash, new_refresh_token)

    from app.core.device_label import device_label_from_ua
    now = datetime.utcnow()
    # Rotate the credential in place. Tabs sharing this session retain valid access.
    matching_session.refresh_token_hash = new_refresh_token_hash
    matching_session.expires_at = min(
        now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
        datetime.utcfromtimestamp(session_start) + timedelta(days=settings.REFRESH_TOKEN_ABSOLUTE_MAX_DAYS),
    )
    matching_session.last_used_at = now
    matching_session.ip = ip or matching_session.ip
    if user_agent:
        matching_session.user_agent = user_agent
        matching_session.device_label = device_label_from_ua(user_agent)
    await db.commit()

    access_token = create_access_token({
        "sid": str(matching_session.id),
        "sub": str(user.id),
        "company_id": jwt_company_id_claim(user.company_id),
        "role": user.role.value,
        "permissions": sorted(list(ROLE_PERMISSIONS.get(user.role, set()))),
    })
    
    return access_token, new_refresh_token


async def logout(
    db: AsyncSession,
    refresh_token: str,
) -> None:
    """Revoke a session."""
    payload = decode_token(refresh_token)
    
    if payload is None or payload.get("type") != "refresh":
        return
    
    user_id = payload.get("sub")
    if not user_id or "company_id" not in payload:
        return

    await _prepare_auth_transaction(db)
    session = await find_session(db, refresh_token, payload, lock=True)
    if session:
        session.revoked_at = datetime.utcnow()
        await db.commit()
