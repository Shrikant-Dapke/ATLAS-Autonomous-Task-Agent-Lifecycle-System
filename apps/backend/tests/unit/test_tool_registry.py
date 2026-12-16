"""Unit tests for the versioned ToolRegistry and 10 Blueprint Section 7 tools."""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.core.errors import NotFoundError, ValidationError
from atlas.tools.enums import ExecutionTarget, RiskClass
from atlas.tools.registry import ToolRegistry

EXPECTED_TEN_TOOLS = {
    "web.search",
    "web.url_reader",
    "browser.fetch",
    "fs.read",
    "fs.write",
    "python.execute",
    "terminal.execute",
    "data.csv_analyze",
    "doc.generate",
    "git.inspect",
}


def test_registry_contains_exact_ten_blueprint_tools_and_strict_schemas() -> None:
    registry = ToolRegistry()
    defs = registry.list_definitions()
    assert len(defs) == 10
    assert {d.name for d in defs} == EXPECTED_TEN_TOOLS

    # Verify terminal.execute is high-risk & prohibited from autonomous execution
    term = registry.get_definition("terminal.execute")
    assert term.default_risk_class == RiskClass.HIGH
    assert term.is_prohibited_autonomous is True
    assert term.default_target == ExecutionTarget.SANDBOX_TERMINAL

    # Verify valid arguments pass and extra properties fail
    assert registry.validate_arguments("web.search", "1.0.0", {"query": "atlas"}) == {
        "query": "atlas"
    }
    with pytest.raises(ValidationError) as exc_info:
        registry.validate_arguments(
            "web.search", "1.0.0", {"query": "atlas", "unexpected": True}
        )
    assert exc_info.value.code == "TOOL_INPUT_INVALID"

    with pytest.raises(ValidationError):
        registry.validate_arguments(
            "fs.write",
            "1.0.0",
            {"relative_path": "a.txt", "content": "hi", "mode": "append"},
        )

    # Unknown tool/version raises TOOL_NOT_FOUND
    with pytest.raises(NotFoundError) as nf:
        registry.get_definition("nonexistent.tool")
    assert nf.value.code == "TOOL_NOT_FOUND"

    with pytest.raises(NotFoundError):
        registry.get_definition("web.search", "9.9.9")

    # Output schema validation enforces strict output contract
    valid_out = registry.validate_output(
        "web.search",
        "1.0.0",
        {
            "query": "atlas",
            "provider": "mock",
            "results": [{"title": "T", "url": "https://example.com", "snippet": "S"}],
        },
    )
    assert valid_out["provider"] == "mock"

    with pytest.raises(ValidationError) as out_err:
        registry.validate_output("web.search", "1.0.0", {"query": "atlas", "extra": 1})
    assert out_err.value.code == "TOOL_OUTPUT_INVALID"


@pytest.mark.asyncio
async def test_registry_sync_to_db_preserves_admin_disabled_toggle(
    db_session: AsyncSession,
) -> None:
    registry = ToolRegistry()
    await registry.sync_to_db(db_session)
    await db_session.commit()

    await registry.set_tool_enabled(
        db_session, name="terminal.execute", version="1.0.0", is_enabled=False
    )
    await db_session.commit()

    # Re-syncing must NOT re-enable an admin-disabled tool
    await registry.sync_to_db(db_session)
    await db_session.commit()

    all_rows = await registry.list_from_db(db_session)
    assert len(all_rows) == 10
    term_row = next(r for r in all_rows if r.name == "terminal.execute")
    assert term_row.is_enabled is False

    enabled_rows = await registry.list_from_db(db_session, enabled_only=True)
    assert len(enabled_rows) == 9
