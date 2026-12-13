"""Integration tests against real Docker PostgreSQL (pgvector) and Redis services."""

import re
import uuid
from collections.abc import AsyncIterator

import pytest
import sqlalchemy as sa
from httpx import ASGITransport, AsyncClient
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.models import AuditLog
from atlas.auth.models import User
from atlas.core.config import Settings
from atlas.core.errors import RateLimitError
from atlas.core.rate_limit import RateLimiter
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.main import create_app

EXPECTED_M1_TABLES = {
    "alembic_version",
    "users",
    "user_sessions",
    "email_verification_tokens",
    "password_reset_tokens",
    "oauth_identities",
    "audit_logs",
}


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_postgres_connectivity_m1_tables_and_pgvector() -> None:
    settings = Settings()
    engine = create_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            identity = (
                await conn.execute(
                    sa.text("SELECT current_user, current_database(), version()")
                )
            ).one()
            assert identity[0] == "atlas"
            assert identity[1] == "atlas"
            assert "PostgreSQL 17" in str(identity[2])

            rows = (
                await conn.execute(
                    sa.text(
                        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
                    )
                )
            ).scalars().all()
            assert EXPECTED_M1_TABLES.issubset(set(rows))

            available = (
                await conn.execute(
                    sa.text(
                        "SELECT default_version FROM pg_available_extensions "
                        "WHERE name = 'vector'"
                    )
                )
            ).scalar_one_or_none()
            assert available is not None

            # Verify pgvector extension loads cleanly without mutating M1 schema state
            await conn.execute(sa.text("CREATE EXTENSION IF NOT EXISTS vector"))
            ext_version = (
                await conn.execute(
                    sa.text("SELECT extversion FROM pg_extension WHERE extname = 'vector'")
                )
            ).scalar_one()
            assert ext_version == available
            await conn.rollback()
    finally:
        await engine.dispose()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_redis_connectivity_and_rate_limiter() -> None:
    settings = Settings()
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    test_key = f"integration:test:{uuid.uuid4()}"
    try:
        assert await redis.ping() is True
        limiter = RateLimiter(redis=redis, enabled=True)
        await limiter.check(test_key, limit=2, window_seconds=30)
        await limiter.check(test_key, limit=2, window_seconds=30)
        with pytest.raises(RateLimitError):
            await limiter.check(test_key, limit=2, window_seconds=30)
    finally:
        await redis.delete(f"rl:{test_key}")
        await redis.aclose()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_stack_ready_and_auth_lifecycle() -> None:
    base_settings = Settings()
    test_settings = base_settings.model_copy(
        update={
            "app_env": "test",
            "log_level": "WARNING",
            "email_provider": "mock",
            "rate_limit_enabled": False,
        }
    )

    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    outbox = InMemoryEmailProvider()

    app = create_app(test_settings)
    app.state.settings = test_settings
    app.state.db_engine = engine
    app.state.session_factory = factory
    app.state.redis = redis
    app.state.email_provider = outbox

    async def _override_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    test_email = f"pg-int-{uuid.uuid4().hex[:10]}@example.com"
    created_user_id: uuid.UUID | None = None

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            ready = await client.get("/api/v1/ready")
            assert ready.status_code == 200
            ready_data = ready.json()
            assert ready_data["status"] == "ready"
            assert ready_data["components"]["database"]["status"] == "ok"
            assert ready_data["components"]["redis"]["status"] == "ok"

            reg = await client.post(
                "/api/v1/auth/register",
                json={
                    "email": test_email,
                    "password": "IntegrationPass123",
                    "full_name": "PG Integration",
                },
            )
            assert reg.status_code == 201
            reg_data = reg.json()
            created_user_id = uuid.UUID(reg_data["user"]["id"])

            match = re.search(r"token:\s*([A-Za-z0-9_-]+)", outbox.outbox[-1].text_body)
            assert match is not None
            verify = await client.post(
                "/api/v1/auth/verify-email", json={"token": match.group(1)}
            )
            assert verify.status_code == 200
            assert verify.json()["email_verified"] is True

            login = await client.post(
                "/api/v1/auth/login",
                json={"email": test_email, "password": "IntegrationPass123"},
            )
            assert login.status_code == 200
            tokens = login.json()

            me = await client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {tokens['access_token']}"},
            )
            assert me.status_code == 200
            assert me.json()["email"] == test_email

            ref = await client.post(
                "/api/v1/auth/refresh",
                json={"refresh_token": tokens["refresh_token"]},
            )
            assert ref.status_code == 200
            rotated = ref.json()

            out = await client.post(
                "/api/v1/auth/logout",
                headers={"Authorization": f"Bearer {rotated['access_token']}"},
                json={"refresh_token": rotated["refresh_token"]},
            )
            assert out.status_code == 200

            me_after = await client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {rotated['access_token']}"},
            )
            assert me_after.status_code == 401
    finally:
        if created_user_id is not None:
            async with factory() as cleanup:
                await cleanup.execute(
                    sa.delete(AuditLog).where(AuditLog.user_id == created_user_id)
                )
                await cleanup.execute(
                    sa.delete(User).where(User.id == created_user_id)
                )
                await cleanup.commit()
        await redis.aclose()
        await engine.dispose()
