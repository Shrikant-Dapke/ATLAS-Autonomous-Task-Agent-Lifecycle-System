"""Intelligence & Planning tables (agents, versions, tasks, plans, steps, events) and RBAC.

Revision ID: 0004_intelligence_planning
Revises: 0003_m3_tools_execution_engine
Create Date: 2026-12-16 19:00:00.000000
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004_intelligence_planning"
down_revision: str | Sequence[str] | None = "0003_m3_tools_execution_engine"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSONBCompat = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

_M4P_PERMISSIONS: list[tuple[str, str, str, str]] = [
    ("tasks:create", "Create and plan new autonomous tasks", "tasks", "create"),
    ("tasks:read:own", "View own tasks, plans, steps, and events", "tasks", "read"),
    ("tasks:update:own", "Update own tasks", "tasks", "update"),
    ("tasks:cancel:own", "Cancel own tasks", "tasks", "cancel"),
    ("agents:read", "Discover built-in and owned agent definitions", "agents", "read"),
    (
        "agents:manage:own",
        "Create, version, and validate own custom or dynamic agents",
        "agents",
        "manage",
    ),
    ("tasks:read:any", "View any user's tasks, plans, and events", "tasks", "read_any"),
    (
        "agents:manage:system",
        "Manage built-in and system agent definitions",
        "agents",
        "manage_system",
    ),
]

_M4P_USER_PERMS = [
    "tasks:create",
    "tasks:read:own",
    "tasks:update:own",
    "tasks:cancel:own",
    "agents:read",
    "agents:manage:own",
]

_M4P_ADMIN_ONLY_PERMS = [
    "tasks:read:any",
]

_M4P_SUPER_ADMIN_ONLY_PERMS = [
    "agents:manage:system",
]

_M4P_ROLE_PERM_MAP: dict[str, list[str]] = {
    "USER": _M4P_USER_PERMS,
    "ADMIN": _M4P_USER_PERMS + _M4P_ADMIN_ONLY_PERMS,
    "SUPER_ADMIN": _M4P_USER_PERMS + _M4P_ADMIN_ONLY_PERMS + _M4P_SUPER_ADMIN_ONLY_PERMS,
}


def _role_uuid(name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:role:{name}")


def _perm_uuid(code: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:perm:{code}")


def upgrade() -> None:
    op.create_table(
        "tasks",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("conversation_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("objective", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="created", nullable=False),
        sa.Column("priority", sa.Integer(), server_default="0", nullable=False),
        sa.Column("autonomy_level", sa.Text(), server_default="assisted", nullable=False),
        sa.Column("data_classification", sa.Text(), server_default="internal", nullable=False),
        sa.Column("execution_preferences_json", JSONBCompat, nullable=False),
        sa.Column("intent_json", JSONBCompat, nullable=True),
        sa.Column("current_plan_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("result_json", JSONBCompat, nullable=True),
        sa.Column("error_json", JSONBCompat, nullable=True),
        sa.Column("retry_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("max_retries", sa.Integer(), server_default="2", nullable=False),
        sa.Column("replan_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("max_replans", sa.Integer(), server_default="2", nullable=False),
        sa.Column("idempotency_key", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_tasks_id_user_id"),
        sa.UniqueConstraint("user_id", "idempotency_key", name="uq_tasks_user_idempotency"),
    )
    op.create_index("idx_tasks_user_status", "tasks", ["user_id", "status"], unique=False)
    op.create_index("idx_tasks_created_at", "tasks", ["created_at"], unique=False)

    op.create_table(
        "agents",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("owner_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("slug", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("agent_type", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="active", nullable=False),
        sa.Column("is_task_scoped", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("scoped_task_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "agent_type IN ('builtin', 'custom', 'dynamic')",
            name="ck_agents_type_valid",
        ),
        sa.CheckConstraint(
            "(agent_type = 'builtin' AND owner_id IS NULL) OR "
            "(agent_type <> 'builtin' AND owner_id IS NOT NULL)",
            name="ck_agents_builtin_owner",
        ),
        sa.CheckConstraint(
            "(NOT is_task_scoped AND scoped_task_id IS NULL) OR "
            "(is_task_scoped AND agent_type = 'dynamic')",
            name="ck_agents_task_scope_valid",
        ),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["scoped_task_id"],
            ["tasks.id"],
            ondelete="SET NULL",
            name="fk_agents_scoped_task",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_agents_builtin_slug",
        "agents",
        ["slug"],
        unique=True,
        postgresql_where=sa.text("owner_id IS NULL"),
        sqlite_where=sa.text("owner_id IS NULL"),
    )
    op.create_index(
        "uq_agents_owner_slug",
        "agents",
        ["owner_id", "slug"],
        unique=True,
        postgresql_where=sa.text("owner_id IS NOT NULL"),
        sqlite_where=sa.text("owner_id IS NOT NULL"),
    )
    op.create_index("idx_agents_owner_type", "agents", ["owner_id", "agent_type"], unique=False)
    op.create_index("idx_agents_status", "agents", ["status"], unique=False)
    op.create_index("idx_agents_scoped_task_id", "agents", ["scoped_task_id"], unique=False)

    op.create_table(
        "agent_versions",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("agent_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("instructions", sa.Text(), nullable=False),
        sa.Column("capabilities", JSONBCompat, nullable=False),
        sa.Column("allowed_tools", JSONBCompat, nullable=False),
        sa.Column("model_policy", JSONBCompat, nullable=False),
        sa.Column("memory_policy", JSONBCompat, nullable=False),
        sa.Column("execution_limits", JSONBCompat, nullable=False),
        sa.Column("output_schema", JSONBCompat, nullable=False),
        sa.Column("definition_hash", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("version >= 1", name="ck_agent_versions_positive"),
        sa.ForeignKeyConstraint(["agent_id"], ["agents.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("agent_id", "version", name="uq_agent_versions_agent_version"),
    )
    op.create_index("idx_agent_versions_agent_id", "agent_versions", ["agent_id"], unique=False)

    op.create_table(
        "agent_tools",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("agent_version_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("tool_name", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["agent_version_id"], ["agent_versions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "agent_version_id", "tool_name", name="uq_agent_tools_version_tool"
        ),
    )
    op.create_index(
        "idx_agent_tools_version_id", "agent_tools", ["agent_version_id"], unique=False
    )

    op.create_table(
        "task_plans",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("task_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("planner_provider", sa.Text(), nullable=False),
        sa.Column("planner_model", sa.Text(), nullable=False),
        sa.Column("graph_json", JSONBCompat, nullable=False),
        sa.Column("plan_hash", sa.Text(), nullable=False),
        sa.Column("validation_errors_json", JSONBCompat, nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("revision >= 1", name="ck_task_plans_revision_positive"),
        sa.ForeignKeyConstraint(
            ["task_id", "user_id"],
            ["tasks.id", "tasks.user_id"],
            ondelete="CASCADE",
            name="fk_task_plans_task_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "task_id", "user_id", name="uq_task_plans_id_task_user"),
        sa.UniqueConstraint("task_id", "revision", name="uq_task_plans_task_revision"),
    )
    op.create_index("idx_task_plans_task_id", "task_plans", ["task_id"], unique=False)

    op.create_table(
        "task_steps",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("plan_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("task_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("step_key", sa.Text(), nullable=False),
        sa.Column("step_order", sa.Integer(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("agent_version_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("tool_name", sa.Text(), nullable=False),
        sa.Column("tool_version", sa.Text(), nullable=False),
        sa.Column("execution_target", sa.Text(), nullable=True),
        sa.Column("dependencies", JSONBCompat, nullable=False),
        sa.Column("expected_output", sa.Text(), nullable=False),
        sa.Column("verification_criteria", JSONBCompat, nullable=False),
        sa.Column("constraints_json", JSONBCompat, nullable=False),
        sa.Column("input_hash", sa.Text(), nullable=False),
        sa.Column("input_ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("input_key_version", sa.Text(), server_default="v1", nullable=False),
        sa.Column("input_redacted_json", JSONBCompat, nullable=False),
        sa.Column("input_purged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("output_json", JSONBCompat, nullable=True),
        sa.Column("error_json", JSONBCompat, nullable=True),
        sa.Column("status", sa.Text(), server_default="pending", nullable=False),
        sa.Column("latest_execution_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("attempt", sa.Integer(), server_default="0", nullable=False),
        sa.Column("max_retries", sa.Integer(), server_default="1", nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "input_ciphertext IS NOT NULL OR input_purged_at IS NOT NULL",
            name="ck_task_steps_input_present_or_purged",
        ),
        sa.ForeignKeyConstraint(
            ["agent_version_id"],
            ["agent_versions.id"],
            ondelete="RESTRICT",
            name="fk_task_steps_agent_version",
        ),
        sa.ForeignKeyConstraint(
            ["plan_id", "task_id", "user_id"],
            ["task_plans.id", "task_plans.task_id", "task_plans.user_id"],
            ondelete="CASCADE",
            name="fk_task_steps_plan_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "task_id", "user_id", name="uq_task_steps_id_task_user"),
        sa.UniqueConstraint("plan_id", "step_key", name="uq_task_steps_plan_step_key"),
    )
    op.create_index("idx_task_steps_plan_order", "task_steps", ["plan_id", "step_order"], unique=False)
    op.create_index("idx_task_steps_task_status", "task_steps", ["task_id", "status"], unique=False)

    op.create_table(
        "task_events",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("task_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("sequence", sa.BigInteger(), nullable=False),
        sa.Column("event_type", sa.Text(), nullable=False),
        sa.Column("payload", JSONBCompat, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["task_id", "user_id"],
            ["tasks.id", "tasks.user_id"],
            ondelete="CASCADE",
            name="fk_task_events_task_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("task_id", "sequence", name="uq_task_events_task_sequence"),
    )
    op.create_index(
        "idx_task_events_task_sequence", "task_events", ["task_id", "sequence"], unique=False
    )

    bind = op.get_bind()
    dangling_exec_refs = int(
        bind.execute(
            sa.text(
                "SELECT COUNT(*) FROM executions "
                "WHERE task_id IS NOT NULL OR step_id IS NOT NULL OR agent_version_id IS NOT NULL"
            )
        ).scalar_one()
    )
    if dangling_exec_refs > 0:
        raise RuntimeError(
            f"Cannot safely apply 0004_intelligence_planning: found {dangling_exec_refs} "
            "pre-existing executions row(s) with non-null task_id, step_id, or "
            "agent_version_id referencing uncreated planning tables."
        )

    with op.batch_alter_table("executions") as batch_op:
        batch_op.create_check_constraint(
            "ck_executions_step_requires_task",
            "step_id IS NULL OR task_id IS NOT NULL",
        )
        batch_op.create_foreign_key(
            "fk_executions_task_owner",
            "tasks",
            ["task_id", "user_id"],
            ["id", "user_id"],
            ondelete="CASCADE",
        )
        batch_op.create_foreign_key(
            "fk_executions_step_owner",
            "task_steps",
            ["step_id", "task_id", "user_id"],
            ["id", "task_id", "user_id"],
            ondelete="CASCADE",
        )
        batch_op.create_foreign_key(
            "fk_executions_agent_version",
            "agent_versions",
            ["agent_version_id"],
            ["id"],
            ondelete="SET NULL",
        )

    perms_table = sa.table(
        "permissions",
        sa.column("id", sa.Uuid(as_uuid=True)),
        sa.column("code", sa.Text()),
        sa.column("description", sa.Text()),
        sa.column("resource", sa.Text()),
        sa.column("action", sa.Text()),
    )
    op.bulk_insert(
        perms_table,
        [
            {
                "id": _perm_uuid(code),
                "code": code,
                "description": desc,
                "resource": resource,
                "action": action,
            }
            for code, desc, resource, action in _M4P_PERMISSIONS
        ],
    )

    rp_table = sa.table(
        "role_permissions",
        sa.column("role_id", sa.Uuid(as_uuid=True)),
        sa.column("permission_id", sa.Uuid(as_uuid=True)),
    )
    op.bulk_insert(
        rp_table,
        [
            {"role_id": _role_uuid(role_name), "permission_id": _perm_uuid(perm_code)}
            for role_name, perm_codes in _M4P_ROLE_PERM_MAP.items()
            for perm_code in perm_codes
        ],
    )


def downgrade() -> None:
    bind = op.get_bind()
    perm_ids = [_perm_uuid(code) for code, _, _, _ in _M4P_PERMISSIONS]
    perm_codes = [code for code, _, _, _ in _M4P_PERMISSIONS]

    rp_table = sa.table("role_permissions", sa.column("permission_id", sa.Uuid(as_uuid=True)))
    perms_table = sa.table("permissions", sa.column("code", sa.Text()))
    bind.execute(sa.delete(rp_table).where(rp_table.c.permission_id.in_(perm_ids)))
    bind.execute(sa.delete(perms_table).where(perms_table.c.code.in_(perm_codes)))

    with op.batch_alter_table("executions") as batch_op:
        batch_op.drop_constraint("fk_executions_agent_version", type_="foreignkey")
        batch_op.drop_constraint("fk_executions_step_owner", type_="foreignkey")
        batch_op.drop_constraint("fk_executions_task_owner", type_="foreignkey")
        batch_op.drop_constraint("ck_executions_step_requires_task", type_="check")

    op.drop_index("idx_task_events_task_sequence", table_name="task_events")
    op.drop_table("task_events")

    op.drop_index("idx_task_steps_task_status", table_name="task_steps")
    op.drop_index("idx_task_steps_plan_order", table_name="task_steps")
    op.drop_table("task_steps")

    op.drop_index("idx_task_plans_task_id", table_name="task_plans")
    op.drop_table("task_plans")

    op.drop_index("idx_agent_tools_version_id", table_name="agent_tools")
    op.drop_table("agent_tools")

    op.drop_index("idx_agent_versions_agent_id", table_name="agent_versions")
    op.drop_table("agent_versions")

    op.drop_index("idx_agents_scoped_task_id", table_name="agents", if_exists=True)
    op.drop_index("idx_agents_status", table_name="agents")
    op.drop_index("idx_agents_owner_type", table_name="agents")
    op.drop_index("uq_agents_owner_slug", table_name="agents")
    op.drop_index("uq_agents_builtin_slug", table_name="agents")
    op.drop_table("agents")

    op.drop_index("idx_tasks_created_at", table_name="tasks")
    op.drop_index("idx_tasks_user_status", table_name="tasks")
    op.drop_table("tasks")
