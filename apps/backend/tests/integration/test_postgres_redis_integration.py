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

EXPECTED_M3_TABLES = {
    "tool_definitions",
    "devices",
    "user_workspaces",
    "executions",
    "policy_decisions",
    "approvals",
    "tool_invocations",
    "execution_artifacts",
}

EXPECTED_PLANNING_TABLES = {
    "agents",
    "agent_versions",
    "agent_tools",
    "tasks",
    "task_plans",
    "task_steps",
    "task_events",
}

EXPECTED_M6_TABLES = {
    "conversations",
    "conversation_messages",
    "knowledge_documents",
    "document_chunks",
    "memories",
    "task_memory_retrievals",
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
            assert (
                EXPECTED_M1_TABLES
                | EXPECTED_M2_TABLES
                | EXPECTED_M3_TABLES
                | EXPECTED_PLANNING_TABLES
                | EXPECTED_M6_TABLES
            ).issubset(set(rows))

            alembic_ver = (
                await conn.execute(sa.text("SELECT version_num FROM alembic_version"))
            ).scalar_one()
            assert alembic_ver == "0005_m6_memory_knowledge"

            role_names = set(
                (await conn.execute(sa.text("SELECT name FROM roles"))).scalars().all()
            )
            assert role_names == {"SUPER_ADMIN", "ADMIN", "USER"}
            perm_count = (
                await conn.execute(sa.text("SELECT count(*) FROM permissions"))
            ).scalar_one()
            assert perm_count == 51

            pg_indexes = set(
                (
                    await conn.execute(
                        sa.text(
                            "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'"
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert {
                "idx_memories_embedding_hnsw",
                "idx_document_chunks_embedding_hnsw",
                "idx_memories_search_tsv",
                "idx_document_chunks_search_tsv",
            }.issubset(pg_indexes)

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

            # 3) Downgrade 0005 -> 0004 -> M3 -> M2 -> M1 -> base -> head on PostgreSQL
            await asyncio.to_thread(command.downgrade, cfg, "0004_intelligence_planning")
            async with temp_engine.connect() as conn:
                m4_perm_count = (
                    await conn.execute(sa.text("SELECT count(*) FROM permissions"))
                ).scalar_one()
                assert m4_perm_count == 43
            await asyncio.to_thread(command.downgrade, cfg, "0003_m3_tools_execution_engine")
            async with temp_engine.connect() as conn:
                m3_perm_count = (
                    await conn.execute(sa.text("SELECT count(*) FROM permissions"))
                ).scalar_one()
                assert m3_perm_count == 35
            await asyncio.to_thread(command.downgrade, cfg, "0002_m2_rbac_user_management")
            async with temp_engine.connect() as conn:
                m2_perm_count = (
                    await conn.execute(sa.text("SELECT count(*) FROM permissions"))
                ).scalar_one()
                assert m2_perm_count == 20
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
                assert (
                    EXPECTED_M1_TABLES
                    | EXPECTED_M2_TABLES
                    | EXPECTED_M3_TABLES
                    | EXPECTED_PLANNING_TABLES
                    | EXPECTED_M6_TABLES
                ).issubset(tables)
                final_perm_count = (
                    await conn.execute(sa.text("SELECT count(*) FROM permissions"))
                ).scalar_one()
                assert final_perm_count == 51
                final_indexes = set(
                    (
                        await conn.execute(
                            sa.text(
                                "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert {
                    "idx_memories_embedding_hnsw",
                    "idx_document_chunks_embedding_hnsw",
                    "idx_memories_search_tsv",
                    "idx_document_chunks_search_tsv",
                }.issubset(final_indexes)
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


@pytest.mark.integration
@pytest.mark.asyncio
async def test_real_postgres_m3_ownership_and_approval_constraints() -> None:
    from datetime import UTC, datetime, timedelta

    from sqlalchemy.exc import IntegrityError

    from atlas.approvals.models import Approval
    from atlas.autonomy.models import PolicyDecisionRecord
    from atlas.bridge.models import Device, UserWorkspace
    from atlas.execution.models import Execution, ExecutionArtifact, ToolInvocation
    from atlas.tools.models import ToolDefinitionRecord

    settings = Settings()
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)
    user_a_id = uuid.uuid4()
    user_b_id = uuid.uuid4()
    tool_id = uuid.uuid4()
    dev_a_id = uuid.uuid4()
    dev_b_id = uuid.uuid4()
    ws_a_id = uuid.uuid4()
    exec_a_id = uuid.uuid4()
    now = datetime.now(UTC)

    try:
        async with factory() as db:
            db.add_all(
                [
                    User(id=user_a_id, email=f"m3-a-{user_a_id.hex[:8]}@example.com"),
                    User(id=user_b_id, email=f"m3-b-{user_b_id.hex[:8]}@example.com"),
                    ToolDefinitionRecord(
                        id=tool_id,
                        name=f"test.tool.{tool_id.hex[:8]}",
                        version="1.0.0",
                        display_name="Test Tool",
                        description="Constraint test tool",
                        category="test",
                        input_schema={"type": "object", "additionalProperties": False},
                        output_schema={"type": "object", "additionalProperties": False},
                        schema_hash="a" * 64,
                        default_risk_class="high",
                        allowed_targets=["local_desktop"],
                        default_target="local_desktop",
                        required_permissions=["tools:execute"],
                        timeout_seconds=15,
                        max_timeout_seconds=30,
                        max_output_bytes=4096,
                    ),
                    Device(
                        id=dev_a_id,
                        user_id=user_a_id,
                        name="Device A",
                        platform="windows",
                        public_key="pk-a",
                        key_fingerprint=f"fp-a-{dev_a_id.hex[:8]}",
                    ),
                    Device(
                        id=dev_b_id,
                        user_id=user_b_id,
                        name="Device B",
                        platform="windows",
                        public_key="pk-b",
                        key_fingerprint=f"fp-b-{dev_b_id.hex[:8]}",
                    ),
                    UserWorkspace(
                        id=ws_a_id,
                        user_id=user_a_id,
                        device_id=dev_a_id,
                        label="WS A",
                        root_path_hash="r" * 64,
                        display_path="C:/WS_A",
                    ),
                ]
            )
            await db.commit()

        # 1) Cross-user workspace bound to User A's device rejected
        async with factory() as db:
            db.add(
                UserWorkspace(
                    user_id=user_b_id,
                    device_id=dev_a_id,
                    label="Bad WS",
                    root_path_hash="x" * 64,
                    display_path="C:/Bad",
                )
            )
            with pytest.raises(IntegrityError):
                await db.commit()
            await db.rollback()

        # 2) Execution with workspace_id but NULL device_id rejected by CHECK
        async with factory() as db:
            db.add(
                Execution(
                    user_id=user_a_id,
                    tool_definition_id=tool_id,
                    tool_name="test.tool",
                    tool_version="1.0.0",
                    execution_location="local_desktop",
                    device_id=None,
                    workspace_id=ws_a_id,
                    autonomy_level="assisted",
                    risk_class="high",
                    input_hash="h" * 64,
                    input_ciphertext=b"cipher-123",
                    input_redacted_json={},
                    timeout_seconds=15,
                )
            )
            with pytest.raises(IntegrityError):
                await db.commit()
            await db.rollback()

        # 3) Execution with User B referencing User A's device rejected
        async with factory() as db:
            db.add(
                Execution(
                    user_id=user_b_id,
                    tool_definition_id=tool_id,
                    tool_name="test.tool",
                    tool_version="1.0.0",
                    execution_location="local_desktop",
                    device_id=dev_a_id,
                    autonomy_level="assisted",
                    risk_class="high",
                    input_hash="h" * 64,
                    input_ciphertext=b"cipher-123",
                    input_redacted_json={},
                    timeout_seconds=15,
                )
            )
            with pytest.raises(IntegrityError):
                await db.commit()
            await db.rollback()

        # 4) Execution missing both input_ciphertext and input_purged_at rejected by CHECK
        async with factory() as db:
            db.add(
                Execution(
                    user_id=user_a_id,
                    tool_definition_id=tool_id,
                    tool_name="test.tool",
                    tool_version="1.0.0",
                    execution_location="local_desktop",
                    device_id=dev_a_id,
                    workspace_id=ws_a_id,
                    autonomy_level="assisted",
                    risk_class="high",
                    input_hash="h" * 64,
                    input_ciphertext=None,
                    input_purged_at=None,
                    input_redacted_json={},
                    timeout_seconds=15,
                )
            )
            with pytest.raises(IntegrityError):
                await db.commit()
            await db.rollback()

        # Valid Execution A
        async with factory() as db:
            db.add(
                Execution(
                    id=exec_a_id,
                    user_id=user_a_id,
                    tool_definition_id=tool_id,
                    tool_name="test.tool",
                    tool_version="1.0.0",
                    execution_location="local_desktop",
                    device_id=dev_a_id,
                    workspace_id=ws_a_id,
                    autonomy_level="assisted",
                    risk_class="high",
                    input_hash="h" * 64,
                    input_ciphertext=b"cipher-valid",
                    input_redacted_json={},
                    timeout_seconds=15,
                )
            )
            await db.commit()

        # 5) Cross-user child records rejected by composite FKs
        for bad_child in (
            PolicyDecisionRecord(
                execution_id=exec_a_id,
                user_id=user_b_id,
                policy_version="v1",
                decision="require_approval",
                risk_class="high",
                resolved_target="local_desktop",
                action_hash="a" * 64,
                reason_codes=[],
                context_snapshot_json={},
            ),
            Approval(
                execution_id=exec_a_id,
                user_id=user_b_id,
                request_sequence=1,
                action_hash="a" * 64,
                action_summary_json={},
                risk_class="high",
                expires_at=now + timedelta(minutes=15),
            ),
            ToolInvocation(
                execution_id=exec_a_id,
                user_id=user_b_id,
                tool_name="test.tool",
                tool_version="1.0.0",
                execution_location="local_desktop",
                input_hash="h" * 64,
                status="completed",
            ),
            ExecutionArtifact(
                execution_id=exec_a_id,
                user_id=user_b_id,
                filename="out.txt",
                media_type="text/plain",
                sha256="s" * 64,
                size_bytes=5,
                storage_key="key/out.txt",
            ),
        ):
            async with factory() as db:
                db.add(bad_child)
                with pytest.raises(IntegrityError):
                    await db.commit()
                await db.rollback()

        # 6) Non-owner approval decision rejected by ck_approvals_owner_only_decision
        async with factory() as db:
            db.add(
                Approval(
                    execution_id=exec_a_id,
                    user_id=user_a_id,
                    request_sequence=1,
                    action_hash="a" * 64,
                    action_summary_json={},
                    risk_class="high",
                    status="approved",
                    decided_at=now,
                    decided_by=user_b_id,
                    expires_at=now + timedelta(minutes=15),
                )
            )
            with pytest.raises(IntegrityError):
                await db.commit()
            await db.rollback()

        # 7) Approval expiry -> legitimate re-approval with same action_hash + single-pending guard
        appv1_id = uuid.uuid4()
        appv2_id = uuid.uuid4()
        async with factory() as db:
            db.add(
                Approval(
                    id=appv1_id,
                    execution_id=exec_a_id,
                    user_id=user_a_id,
                    request_sequence=1,
                    action_hash="a" * 64,
                    action_summary_json={},
                    risk_class="high",
                    status="pending",
                    expires_at=now + timedelta(minutes=15),
                )
            )
            await db.commit()

        # Second simultaneous pending approval blocked
        async with factory() as db:
            db.add(
                Approval(
                    execution_id=exec_a_id,
                    user_id=user_a_id,
                    request_sequence=2,
                    action_hash="a" * 64,
                    action_summary_json={},
                    risk_class="high",
                    status="pending",
                    expires_at=now + timedelta(minutes=15),
                )
            )
            with pytest.raises(IntegrityError):
                await db.commit()
            await db.rollback()

        # Expire #1 -> legitimate re-approval #2 with same action_hash succeeds
        async with factory() as db:
            row = await db.scalar(sa.select(Approval).where(Approval.id == appv1_id))
            assert row is not None
            row.status = "expired"
            await db.commit()

        async with factory() as db:
            db.add(
                Approval(
                    id=appv2_id,
                    execution_id=exec_a_id,
                    user_id=user_a_id,
                    request_sequence=2,
                    action_hash="a" * 64,
                    action_summary_json={},
                    risk_class="high",
                    status="approved",
                    decided_at=now,
                    decided_by=user_a_id,
                    expires_at=now + timedelta(minutes=15),
                    consumed_at=now,
                    consumed_by_attempt=1,
                )
            )
            await db.commit()

        # Purging input_ciphertext with input_purged_at set succeeds
        async with factory() as db:
            ex = await db.scalar(sa.select(Execution).where(Execution.id == exec_a_id))
            assert ex is not None
            ex.input_ciphertext = None
            ex.input_purged_at = now
            await db.commit()
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(User).where(User.id.in_([user_a_id, user_b_id])))
            await cleanup.execute(
                sa.delete(ToolDefinitionRecord).where(ToolDefinitionRecord.id == tool_id)
            )
            await cleanup.commit()
        await engine.dispose()
