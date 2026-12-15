"""Integration tests against real Docker PostgreSQL (pgvector) and Redis services."""

import re
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from arq import create_pool
from arq.worker import Worker
from httpx import ASGITransport, AsyncClient
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.models import AuditLog
from atlas.auth.models import User
from atlas.auth.security import DESKTOP_TRANSPORT_HEADER, DESKTOP_TRANSPORT_VALUE
from atlas.core.config import Settings
from atlas.core.errors import RateLimitError
from atlas.core.rate_limit import RateLimiter
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.main import create_app
from atlas.workers.settings import WorkerSettings, build_redis_settings

EXPECTED_M1_TABLES = {
    "alembic_version",
    "users",
    "user_sessions",
    "email_verification_tokens",
    "password_reset_tokens",
    "oauth_identities",
    "audit_logs",
}

EXPECTED_M2_TABLES = {
    "roles",
    "permissions",
    "role_permissions",
    "user_roles",
    "user_credentials",
    "user_preferences",
    "account_security_events",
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
            assert (EXPECTED_M1_TABLES | EXPECTED_M2_TABLES).issubset(set(rows))

            alembic_ver = (
                await conn.execute(sa.text("SELECT version_num FROM alembic_version"))
            ).scalar_one()
            assert alembic_ver == "0002_m2_rbac_user_management"

            role_names = set(
                (await conn.execute(sa.text("SELECT name FROM roles"))).scalars().all()
            )
            assert role_names == {"SUPER_ADMIN", "ADMIN", "USER"}
            perm_count = (
                await conn.execute(sa.text("SELECT count(*) FROM permissions"))
            ).scalar_one()
            assert perm_count == 20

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
            assert "refresh_token" not in reg_data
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
            assert "refresh_token" not in tokens
            csrf_token = login.cookies.get("atlas_csrf_token")
            assert csrf_token

            me = await client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {tokens['access_token']}"},
            )
            assert me.status_code == 200
            assert me.json()["email"] == test_email

            ref = await client.post(
                "/api/v1/auth/refresh",
                headers={"X-CSRF-Token": csrf_token},
                json={},
            )
            assert ref.status_code == 200
            rotated = ref.json()
            rotated_csrf = ref.cookies.get("atlas_csrf_token") or csrf_token

            out = await client.post(
                "/api/v1/auth/logout",
                headers={
                    "Authorization": f"Bearer {rotated['access_token']}",
                    "X-CSRF-Token": rotated_csrf,
                },
            )
            assert out.status_code == 200

            me_after = await client.get(
                "/api/v1/auth/me",
                headers={"Authorization": f"Bearer {rotated['access_token']}"},
            )
            assert me_after.status_code == 401

            # Verify dedicated Desktop token flow against live PostgreSQL & Redis
            desk_hdr = {DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE}
            desk_login = await client.post(
                "/api/v1/auth/desktop/login",
                headers=desk_hdr,
                json={"email": test_email, "password": "IntegrationPass123"},
            )
            assert desk_login.status_code == 200
            desk_pair = desk_login.json()
            desk_ref = await client.post(
                "/api/v1/auth/desktop/refresh",
                headers=desk_hdr,
                json={"refresh_token": desk_pair["refresh_token"]},
            )
            assert desk_ref.status_code == 200
            desk_out = await client.post(
                "/api/v1/auth/desktop/logout",
                headers={**desk_hdr, "Authorization": f"Bearer {desk_ref.json()['access_token']}"},
            )
            assert desk_out.status_code == 200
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


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_arq_worker_enqueue_and_execute_health_ping() -> None:
    settings = Settings()
    redis_settings = build_redis_settings(settings.redis_url)
    queue_name = f"atlas:test:arq:{uuid.uuid4().hex[:8]}"
    pool = await create_pool(redis_settings, default_queue_name=queue_name)
    worker = Worker(
        functions=WorkerSettings.functions,
        redis_pool=pool,
        queue_name=queue_name,
        burst=True,
        handle_signals=False,
        health_check_key=f"{queue_name}:health",
    )
    job_id = f"m1-arq-{uuid.uuid4().hex[:8]}"
    try:
        job = await pool.enqueue_job(
            "health_ping_job", "m1-audit", _job_id=job_id, _queue_name=queue_name
        )
        assert job is not None
        await worker.async_run()
        result = await job.result(timeout=5)
        assert result == {"status": "ok", "echo": "m1-audit"}
    finally:
        await pool.delete(queue_name, f"{queue_name}:health", f"arq:result:{job_id}")
        await pool.aclose()


def _replace_db_name(db_url: str, new_db_name: str) -> str:
    parts = urlsplit(db_url)
    return urlunsplit((parts.scheme, parts.netloc, f"/{new_db_name}", parts.query, parts.fragment))


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_postgres_m1_to_m2_upgrade_and_clean_roundtrip() -> None:
    import asyncio

    settings = Settings()
    temp_db_name = f"atlas_mig_{uuid.uuid4().hex[:10]}"
    admin_url = _replace_db_name(settings.database_url, "postgres")
    temp_url = _replace_db_name(settings.database_url, temp_db_name)

    admin_engine = create_engine(admin_url)
    backend_dir = Path(__file__).resolve().parents[2]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg.set_main_option("sqlalchemy.url", temp_url)

    try:
        async with admin_engine.connect() as conn:
            autocommit_conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
            await autocommit_conn.execute(sa.text(f'CREATE DATABASE "{temp_db_name}"'))

        # 1) Upgrade clean PostgreSQL DB to M1 and seed active + inactive M1 users
        await asyncio.to_thread(command.upgrade, cfg, "0001_m1_foundation_auth")

        temp_engine = create_engine(temp_url)
        try:
            active_id = uuid.uuid4()
            inactive_id = uuid.uuid4()
            async with temp_engine.begin() as conn:
                await conn.execute(
                    sa.text(
                        "INSERT INTO users (id, email, email_verified, is_active) "
                        "VALUES (:id, :email, true, :active)"
                    ),
                    [
                        {"id": active_id, "email": "m1-active@example.com", "active": True},
                        {"id": inactive_id, "email": "m1-inactive@example.com", "active": False},
                    ],
                )

            # 2) Upgrade existing M1 PostgreSQL database to M2 head and verify backfill
            await asyncio.to_thread(command.upgrade, cfg, "head")

            async with temp_engine.connect() as conn:
                rows = (
                    await conn.execute(
                        sa.text(
                            "SELECT id, account_status, timezone, locale "
                            "FROM users ORDER BY email"
                        )
                    )
                ).all()
                by_id = {r[0]: r for r in rows}
                assert by_id[active_id][1] == "active"
                assert by_id[active_id][2] == "UTC"
                assert by_id[active_id][3] == "en-US"
                assert by_id[inactive_id][1] == "deactivated"

                role_count = (
                    await conn.execute(
                        sa.text(
                            "SELECT count(*) FROM user_roles ur "
                            "JOIN roles r ON r.id = ur.role_id "
                            "WHERE r.name = 'USER'"
                        )
                    )
                ).scalar_one()
                assert role_count == 2
                cred_count = (
                    await conn.execute(sa.text("SELECT count(*) FROM user_credentials"))
                ).scalar_one()
                assert cred_count == 2
                pref_count = (
                    await conn.execute(sa.text("SELECT count(*) FROM user_preferences"))
                ).scalar_one()
                assert pref_count == 2

            # 3) Downgrade M2 -> M1 -> base -> head on PostgreSQL
            await asyncio.to_thread(command.downgrade, cfg, "0001_m1_foundation_auth")
            await asyncio.to_thread(command.downgrade, cfg, "base")
            await asyncio.to_thread(command.upgrade, cfg, "head")

            async with temp_engine.connect() as conn:
                tables = set(
                    (
                        await conn.execute(
                            sa.text(
                                "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert (EXPECTED_M1_TABLES | EXPECTED_M2_TABLES).issubset(tables)
        finally:
            await temp_engine.dispose()
    finally:
        async with admin_engine.connect() as conn:
            autocommit_conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
            await autocommit_conn.execute(
                sa.text(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = :db AND pid <> pg_backend_pid()"
                ),
                {"db": temp_db_name},
            )
            await autocommit_conn.execute(sa.text(f'DROP DATABASE IF EXISTS "{temp_db_name}"'))
        await admin_engine.dispose()
