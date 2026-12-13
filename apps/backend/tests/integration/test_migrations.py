"""Migration tests verifying Alembic upgrade/downgrade/upgrade for the 6 M1 tables."""

from pathlib import Path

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


def test_alembic_m1_upgrade_downgrade_roundtrip(tmp_path: Path) -> None:
    backend_dir = Path(__file__).resolve().parents[2]
    db_path = tmp_path / "alembic_roundtrip.db"
    sync_url = f"sqlite:///{db_path.as_posix()}"
    async_url = f"sqlite+aiosqlite:///{db_path.as_posix()}"

    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    cfg.set_main_option("sqlalchemy.url", async_url)

    command.upgrade(cfg, "head")

    engine = create_engine(sync_url)
    tables_after_up = set(inspect(engine).get_table_names())
    assert EXPECTED_M1_TABLES.issubset(tables_after_up)
    engine.dispose()

    command.downgrade(cfg, "base")

    engine = create_engine(sync_url)
    tables_after_down = set(inspect(engine).get_table_names())
    assert EXPECTED_M1_TABLES.isdisjoint(tables_after_down)
    engine.dispose()

    command.upgrade(cfg, "head")

    engine = create_engine(sync_url)
    tables_after_reup = set(inspect(engine).get_table_names())
    assert EXPECTED_M1_TABLES.issubset(tables_after_reup)
    engine.dispose()
