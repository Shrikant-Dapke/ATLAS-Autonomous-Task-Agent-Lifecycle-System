"""Migration tests verifying Alembic upgrade/downgrade/upgrade for all 21 M1+M2+M3 tables."""

from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect

EXPECTED_M1_TABLES = {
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

EXPECTED_ALL_TABLES = (
    EXPECTED_M1_TABLES
    | EXPECTED_M2_TABLES
    | EXPECTED_M3_TABLES
    | EXPECTED_PLANNING_TABLES
    | EXPECTED_M6_TABLES
)


def test_alembic_m1_m2_m3_upgrade_downgrade_roundtrip(tmp_path: Path) -> None:
    backend_dir = Path(__file__).resolve().parents[2]
    db_path = tmp_path / "alembic_roundtrip.db"
    sync_url = f"sqlite:///{db_path.as_posix()}"
    async_url = f"sqlite+aiosqlite:///{db_path.as_posix()}"

    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg.set_main_option("sqlalchemy.url", async_url)

    command.upgrade(cfg, "head")

    engine = create_engine(sync_url)
    inspector = inspect(engine)
    tables_after_up = set(inspector.get_table_names())
    assert EXPECTED_ALL_TABLES.issubset(tables_after_up)

    user_cols = {col["name"] for col in inspector.get_columns("users")}
    assert {"account_status", "bio", "timezone", "locale", "deleted_at"}.issubset(user_cols)

    exec_cols = {col["name"] for col in inspector.get_columns("executions")}
    assert {
        "task_id",
        "step_id",
        "agent_version_id",
        "input_ciphertext",
        "input_key_version",
        "input_purged_at",
    }.issubset(exec_cols)

    with engine.connect() as conn:
        seeded_roles = {
            row[0] for row in conn.execute(sa.text("SELECT name FROM roles")).fetchall()
        }
        assert seeded_roles == {"SUPER_ADMIN", "ADMIN", "USER"}
        perm_count = conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one()
        assert perm_count == 51
    engine.dispose()

    # Downgrade 0005 -> 0004
    command.downgrade(cfg, "0004_intelligence_planning")
    engine = create_engine(sync_url)
    tables_at_m4 = set(inspect(engine).get_table_names())
    assert (
        EXPECTED_M1_TABLES | EXPECTED_M2_TABLES | EXPECTED_M3_TABLES | EXPECTED_PLANNING_TABLES
    ).issubset(tables_at_m4)
    assert EXPECTED_M6_TABLES.isdisjoint(tables_at_m4)
    with engine.connect() as conn:
        assert conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one() == 43
    engine.dispose()

    # Downgrade 0004 -> M3
    command.downgrade(cfg, "0003_m3_tools_execution_engine")
    engine = create_engine(sync_url)
    tables_at_m3 = set(inspect(engine).get_table_names())
    assert (EXPECTED_M1_TABLES | EXPECTED_M2_TABLES | EXPECTED_M3_TABLES).issubset(tables_at_m3)
    assert EXPECTED_PLANNING_TABLES.isdisjoint(tables_at_m3)
    with engine.connect() as conn:
        assert conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one() == 35
    engine.dispose()

    # Downgrade M3 -> M2
    command.downgrade(cfg, "0002_m2_rbac_user_management")
    engine = create_engine(sync_url)
    tables_at_m2 = set(inspect(engine).get_table_names())
    assert (EXPECTED_M1_TABLES | EXPECTED_M2_TABLES).issubset(tables_at_m2)
    assert (EXPECTED_M3_TABLES | EXPECTED_PLANNING_TABLES).isdisjoint(tables_at_m2)
    with engine.connect() as conn:
        assert conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one() == 20
    engine.dispose()

    # Downgrade M2 -> M1
    command.downgrade(cfg, "0001_m1_foundation_auth")
    engine = create_engine(sync_url)
    tables_at_m1 = set(inspect(engine).get_table_names())
    assert EXPECTED_M1_TABLES.issubset(tables_at_m1)
    assert (
        EXPECTED_M2_TABLES | EXPECTED_M3_TABLES | EXPECTED_PLANNING_TABLES
    ).isdisjoint(tables_at_m1)
    engine.dispose()

    # Downgrade M1 -> base
    command.downgrade(cfg, "base")
    engine = create_engine(sync_url)
    tables_after_down = set(inspect(engine).get_table_names())
    assert EXPECTED_ALL_TABLES.isdisjoint(tables_after_down)
    engine.dispose()

    # Re-upgrade base -> head
    command.upgrade(cfg, "head")
    engine = create_engine(sync_url)
    tables_after_reup = set(inspect(engine).get_table_names())
    assert EXPECTED_ALL_TABLES.issubset(tables_after_reup)
    with engine.connect() as conn:
        assert conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one() == 51
    engine.dispose()


def test_alembic_0004_preserves_valid_m3_data_and_rejects_dangling_exec_refs(
    tmp_path: Path,
) -> None:
    import uuid

    import pytest

    backend_dir = Path(__file__).resolve().parents[2]

    # 1. Valid M3 database with existing Execution row (NULL task/step/agent_version) upgrades OK.
    db_ok = tmp_path / "m3_with_data.db"
    cfg_ok = Config(str(backend_dir / "alembic.ini"))
    cfg_ok.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg_ok.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db_ok.as_posix()}")

    command.upgrade(cfg_ok, "0003_m3_tools_execution_engine")
    eng_ok = create_engine(f"sqlite:///{db_ok.as_posix()}")
    user_id = str(uuid.uuid4())
    tool_id = str(uuid.uuid4())
    exec_id = str(uuid.uuid4())
    with eng_ok.begin() as conn:
        conn.execute(
            sa.text(
                "INSERT INTO users (id, email) VALUES (:uid, 'm3legacy@example.com')"
            ),
            {"uid": user_id},
        )
        conn.execute(
            sa.text(
                "INSERT INTO tool_definitions ("
                "id, name, version, display_name, description, category, input_schema, "
                "output_schema, schema_hash, default_risk_class, allowed_targets, default_target, "
                "required_permissions, timeout_seconds, max_timeout_seconds, max_output_bytes"
                ") VALUES ("
                ":tid, 'data.csv_analyze', '1.0.0', 'CSV', 'Analyze', 'data', '{}', '{}', "
                "'h', 'low', '[\"sandbox_python\"]', 'sandbox_python', '[\"tools:execute\"]', "
                "30, 60, 65536)"
            ),
            {"tid": tool_id},
        )
        conn.execute(
            sa.text(
                "INSERT INTO executions ("
                "id, user_id, tool_definition_id, tool_name, tool_version, execution_location, "
                "status, autonomy_level, data_classification, risk_class, attempt, input_hash, "
                "input_key_version, input_redacted_json, input_purged_at, timeout_seconds"
                ") VALUES ("
                ":eid, :uid, :tid, 'data.csv_analyze', '1.0.0', 'sandbox_python', 'completed', "
                "'assisted', 'internal', 'low', 1, 'abc', 'v1', '{}', CURRENT_TIMESTAMP, 30)"
            ),
            {"eid": exec_id, "uid": user_id, "tid": tool_id},
        )
    eng_ok.dispose()

    command.upgrade(cfg_ok, "head")
    eng_after = create_engine(f"sqlite:///{db_ok.as_posix()}")
    with eng_after.connect() as conn:
        assert (
            conn.execute(
                sa.text("SELECT status FROM executions WHERE id = :eid"), {"eid": exec_id}
            ).scalar_one()
            == "completed"
        )
    eng_after.dispose()

    # 2. Pre-M4 Execution containing non-null task_id fails fast with explicit RuntimeError.
    db_bad = tmp_path / "m3_dangling.db"
    cfg_bad = Config(str(backend_dir / "alembic.ini"))
    cfg_bad.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg_bad.set_main_option("sqlalchemy.url", f"sqlite+aiosqlite:///{db_bad.as_posix()}")

    command.upgrade(cfg_bad, "0003_m3_tools_execution_engine")
    eng_bad = create_engine(f"sqlite:///{db_bad.as_posix()}")
    with eng_bad.begin() as conn:
        conn.execute(
            sa.text("INSERT INTO users (id, email) VALUES (:uid, 'm3bad@example.com')"),
            {"uid": user_id},
        )
        conn.execute(
            sa.text(
                "INSERT INTO tool_definitions ("
                "id, name, version, display_name, description, category, input_schema, "
                "output_schema, schema_hash, default_risk_class, allowed_targets, default_target, "
                "required_permissions, timeout_seconds, max_timeout_seconds, max_output_bytes"
                ") VALUES ("
                ":tid, 'data.csv_analyze', '1.0.0', 'CSV', 'Analyze', 'data', '{}', '{}', "
                "'h', 'low', '[\"sandbox_python\"]', 'sandbox_python', '[\"tools:execute\"]', "
                "30, 60, 65536)"
            ),
            {"tid": tool_id},
        )
        conn.execute(
            sa.text(
                "INSERT INTO executions ("
                "id, user_id, task_id, tool_definition_id, tool_name, tool_version, "
                "execution_location, status, autonomy_level, data_classification, risk_class, "
                "attempt, input_hash, input_key_version, input_redacted_json, input_purged_at, "
                "timeout_seconds"
                ") VALUES ("
                ":eid, :uid, :fake_tid, :tid, 'data.csv_analyze', '1.0.0', 'sandbox_python', "
                "'completed', 'assisted', 'internal', 'low', 1, 'abc', 'v1', '{}', "
                "CURRENT_TIMESTAMP, 30)"
            ),
            {"eid": exec_id, "uid": user_id, "fake_tid": str(uuid.uuid4()), "tid": tool_id},
        )
    eng_bad.dispose()

    with pytest.raises(RuntimeError, match="Cannot safely apply 0004_intelligence_planning"):
        command.upgrade(cfg_bad, "head")


def test_alembic_0005_nullifies_dangling_task_conversation_id(tmp_path: Path) -> None:
    import uuid

    backend_dir = Path(__file__).resolve().parents[2]
    db_path = tmp_path / "m4_dangling_conv.db"
    sync_url = f"sqlite:///{db_path.as_posix()}"
    async_url = f"sqlite+aiosqlite:///{db_path.as_posix()}"

    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg.set_main_option("sqlalchemy.url", async_url)

    command.upgrade(cfg, "0004_intelligence_planning")
    eng = create_engine(sync_url)
    user_id = str(uuid.uuid4())
    task_id = str(uuid.uuid4())
    with eng.begin() as conn:
        conn.execute(
            sa.text("INSERT INTO users (id, email) VALUES (:uid, 'm4conv@example.com')"),
            {"uid": user_id},
        )
        conn.execute(
            sa.text(
                "INSERT INTO tasks (id, user_id, conversation_id, title, objective, "
                "execution_preferences_json) VALUES (:tid, :uid, :cid, 'Test', 'Obj', '{}')"
            ),
            {"tid": task_id, "uid": user_id, "cid": str(uuid.uuid4())},
        )
    eng.dispose()

    command.upgrade(cfg, "head")
    eng_after = create_engine(sync_url)
    with eng_after.connect() as conn:
        row = conn.execute(
            sa.text("SELECT id, conversation_id FROM tasks WHERE id = :tid"),
            {"tid": task_id},
        ).one()
        assert row[0] == task_id
        assert row[1] is None
    eng_after.dispose()
