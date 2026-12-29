from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.orm import declarative_base
from app.core.config import settings

# Convert postgresql:// to postgresql+asyncpg:// for async operations
database_url = settings.DATABASE_URL
if database_url.startswith("postgresql://"):
    database_url = database_url.replace("postgresql://", "postgresql+asyncpg://", 1)

from app.core.postgres_tls import connection_options
database_url, connect_args = connection_options(database_url)

engine = create_async_engine(
    database_url,
    echo=False,
    hide_parameters=True,
    future=True,
    pool_pre_ping=True,
    pool_recycle=900,
    pool_timeout=5,
    connect_args={**connect_args, "timeout": 5},
)

AsyncSessionLocal = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)

Base = declarative_base()


async def get_db() -> AsyncSession:
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()

