"""Async SQLAlchemy 2 engine, session lifecycle, and database health check."""

from collections.abc import AsyncIterator

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from atlas.core.config import get_settings


def create_engine(database_url: str | None = None) -> AsyncEngine:
    """Create an async SQLAlchemy engine."""
    url = database_url or get_settings().database_url
    kwargs: dict[str, object] = {"pool_pre_ping": True}
    if not url.startswith("sqlite"):
        kwargs["pool_size"] = 10
        kwargs["max_overflow"] = 20
    return create_async_engine(url, **kwargs)


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    """Create an async_sessionmaker bound to `engine`."""
    return async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def init_db(
    database_url: str | None = None,
) -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    """Initialize global engine and session factory."""
    global _engine, _session_factory
    _engine = create_engine(database_url)
    _session_factory = create_session_factory(_engine)
    return _engine, _session_factory


async def close_db() -> None:
    """Dispose the global database engine."""
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
    _engine = None
    _session_factory = None


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    """Return initialized session factory, initializing lazily if needed."""
    global _session_factory
    if _session_factory is None:
        init_db()
    assert _session_factory is not None
    return _session_factory


async def get_db_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency yielding an AsyncSession."""
    factory = get_session_factory()
    async with factory() as session:
        yield session


async def check_database_health(
    engine: AsyncEngine | None = None, *, allow_global_fallback: bool = True
) -> tuple[bool, str | None]:
    """Execute a lightweight SELECT 1 health check."""
    target = engine if (engine is not None or not allow_global_fallback) else _engine
    if target is None:
        return False, "Database engine not initialized"
    try:
        async with target.connect() as conn:
            await conn.execute(sa.text("SELECT 1"))
        return True, None
    except Exception as exc:
        return False, str(exc)
