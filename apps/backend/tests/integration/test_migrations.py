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

EXPECTED_ALL_TABLES = EXPECTED_M1_TABLES | EXPECTED_M2_TABLES | EXPECTED_M3_TABLES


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
        assert perm_count == 35
    engine.dispose()

    # Downgrade M3 -> M2
    command.downgrade(cfg, "0002_m2_rbac_user_management")
    engine = create_engine(sync_url)
    tables_at_m2 = set(inspect(engine).get_table_names())
    assert (EXPECTED_M1_TABLES | EXPECTED_M2_TABLES).issubset(tables_at_m2)
    assert EXPECTED_M3_TABLES.isdisjoint(tables_at_m2)
    with engine.connect() as conn:
        assert conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one() == 20
    engine.dispose()

    # Downgrade M2 -> M1
    command.downgrade(cfg, "0001_m1_foundation_auth")
    engine = create_engine(sync_url)
    tables_at_m1 = set(inspect(engine).get_table_names())
    assert EXPECTED_M1_TABLES.issubset(tables_at_m1)
    assert (EXPECTED_M2_TABLES | EXPECTED_M3_TABLES).isdisjoint(tables_at_m1)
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
        assert conn.execute(sa.text("SELECT count(*) FROM permissions")).scalar_one() == 35
    engine.dispose()
