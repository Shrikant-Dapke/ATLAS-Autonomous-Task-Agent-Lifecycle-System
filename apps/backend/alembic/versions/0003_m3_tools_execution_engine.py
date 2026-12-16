"""M3 Tools & Execution Engine tables, composite ownership constraints, and RBAC permissions.

Revision ID: 0003_m3_tools_execution_engine
Revises: 0002_m2_rbac_user_management
Create Date: 2026-12-15 15:15:00.000000
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003_m3_tools_execution_engine"
down_revision: str | Sequence[str] | None = "0002_m2_rbac_user_management"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSONBCompat = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

_M3_PERMISSIONS: list[tuple[str, str, str, str]] = [
    ("tools:read", "Discover available tools and schemas", "tools", "read"),
    ("tools:execute", "Submit tool executions", "tools", "execute"),
    ("executions:read:own", "View own tool executions", "executions", "read"),
    ("executions:cancel:own", "Cancel own tool executions", "executions", "cancel"),
    ("approvals:read:own", "View own execution approvals", "approvals", "read"),
    (
        "approvals:decide:own",
        "Approve or reject own pending execution approvals",
        "approvals",
        "decide",
    ),
    (
        "devices:manage:own",
        "Enroll, inspect, and revoke own desktop devices",
        "devices",
        "manage",
    ),
    (
        "workspaces:manage:own",
        "Authorize and remove own local workspaces",
        "workspaces",
        "manage",
    ),
    ("artifacts:read:own", "Download own execution artifacts", "artifacts", "read"),
    (
        "bridge:connect:own",
        "Connect own desktop device to the execution bridge",
        "bridge",
        "connect",
    ),
    ("executions:read:any", "View any user's execution records", "executions", "read_any"),
    ("approvals:read:any", "View any user's approval metadata", "approvals", "read_any"),
    ("tools:manage", "Enable or disable tool versions", "tools", "manage"),
    ("approvals:cancel:any", "Cancel pending approvals across users", "approvals", "cancel_any"),
    (
        "sandbox:manage",
        "Manage isolated sandbox configuration and health",
        "sandbox",
        "manage",
    ),
]

_M3_USER_PERMS = [
    "tools:read",
    "tools:execute",
    "executions:read:own",
    "executions:cancel:own",
    "approvals:read:own",
    "approvals:decide:own",
    "devices:manage:own",
    "workspaces:manage:own",
    "artifacts:read:own",
    "bridge:connect:own",
]

_M3_ADMIN_ONLY_PERMS = [
    "executions:read:any",
    "approvals:read:any",
    "tools:manage",
]

_M3_SUPER_ADMIN_ONLY_PERMS = [
    "approvals:cancel:any",
    "sandbox:manage",
]

_M3_ROLE_PERM_MAP: dict[str, list[str]] = {
    "USER": _M3_USER_PERMS,
    "ADMIN": _M3_USER_PERMS + _M3_ADMIN_ONLY_PERMS,
    "SUPER_ADMIN": _M3_USER_PERMS + _M3_ADMIN_ONLY_PERMS + _M3_SUPER_ADMIN_ONLY_PERMS,
}


def _role_uuid(name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:role:{name}")


def _perm_uuid(code: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:perm:{code}")


def upgrade() -> None:
    op.create_table(
        "tool_definitions",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("version", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("category", sa.Text(), nullable=False),
        sa.Column("input_schema", JSONBCompat, nullable=False),
        sa.Column("output_schema", JSONBCompat, nullable=False),
        sa.Column("schema_hash", sa.Text(), nullable=False),
        sa.Column("default_risk_class", sa.Text(), nullable=False),
        sa.Column("allowed_targets", JSONBCompat, nullable=False),
        sa.Column("default_target", sa.Text(), nullable=False),
        sa.Column("required_permissions", JSONBCompat, nullable=False),
        sa.Column("timeout_seconds", sa.Integer(), nullable=False),
        sa.Column("max_timeout_seconds", sa.Integer(), nullable=False),
        sa.Column("max_output_bytes", sa.Integer(), nullable=False),
        sa.Column("requires_workspace", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("supports_cancellation", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("network_access", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column(
            "is_prohibited_autonomous", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
        sa.Column("is_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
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
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", "version", name="uq_tool_definitions_name_version"),
    )
    op.create_index("idx_tool_definitions_name", "tool_definitions", ["name"], unique=False)
    op.create_index(
        "idx_tool_definitions_enabled", "tool_definitions", ["is_enabled"], unique=False
    )

    op.create_table(
        "devices",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("platform", sa.Text(), nullable=False),
        sa.Column("public_key", sa.Text(), nullable=False),
        sa.Column("key_fingerprint", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="offline", nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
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
        sa.UniqueConstraint("id", "user_id", name="uq_devices_id_user_id"),
        sa.UniqueConstraint("user_id", "key_fingerprint", name="uq_devices_user_fingerprint"),
    )
    op.create_index("idx_devices_user_status", "devices", ["user_id", "status"], unique=False)

    op.create_table(
        "user_workspaces",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("device_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("root_path_hash", sa.Text(), nullable=False),
        sa.Column("display_path", sa.Text(), nullable=False),
        sa.Column("access_mode", sa.Text(), server_default="read_only", nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.true(), nullable=False),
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
        sa.ForeignKeyConstraint(
            ["device_id", "user_id"],
            ["devices.id", "devices.user_id"],
            ondelete="CASCADE",
            name="fk_user_workspaces_device_owner",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", "device_id", name="uq_user_workspaces_id_user_device"),
        sa.UniqueConstraint(
            "user_id", "device_id", "root_path_hash", name="uq_user_workspaces_user_device_root"
        ),
    )
    op.create_index(
        "idx_user_workspaces_user_device",
        "user_workspaces",
        ["user_id", "device_id"],
        unique=False,
    )

    op.create_table(
        "executions",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("task_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("step_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("agent_version_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("tool_definition_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("tool_name", sa.Text(), nullable=False),
        sa.Column("tool_version", sa.Text(), nullable=False),
        sa.Column("execution_location", sa.Text(), nullable=False),
        sa.Column("device_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("workspace_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("status", sa.Text(), server_default="created", nullable=False),
        sa.Column("autonomy_level", sa.Text(), nullable=False),
        sa.Column("data_classification", sa.Text(), server_default="internal", nullable=False),
        sa.Column("risk_class", sa.Text(), nullable=False),
        sa.Column("attempt", sa.Integer(), server_default="1", nullable=False),
        sa.Column("idempotency_key", sa.Text(), nullable=True),
        sa.Column("input_hash", sa.Text(), nullable=False),
        sa.Column("input_ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("input_key_version", sa.Text(), server_default="v1", nullable=False),
        sa.Column("input_redacted_json", JSONBCompat, nullable=False),
        sa.Column("input_purged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("output_json", JSONBCompat, nullable=True),
        sa.Column("error_json", JSONBCompat, nullable=True),
        sa.Column("timeout_seconds", sa.Integer(), nullable=False),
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
            "workspace_id IS NULL OR device_id IS NOT NULL",
            name="ck_executions_workspace_requires_device",
        ),
        sa.CheckConstraint(
            "input_ciphertext IS NOT NULL OR input_purged_at IS NOT NULL",
            name="ck_executions_input_present_or_purged",
        ),
        sa.ForeignKeyConstraint(
            ["device_id", "user_id"],
            ["devices.id", "devices.user_id"],
            ondelete="CASCADE",
            name="fk_executions_device_owner",
        ),
        sa.ForeignKeyConstraint(
            ["tool_definition_id"], ["tool_definitions.id"], ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["workspace_id", "user_id", "device_id"],
            ["user_workspaces.id", "user_workspaces.user_id", "user_workspaces.device_id"],
            ondelete="CASCADE",
            name="fk_executions_workspace_owner_device",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_executions_id_user_id"),
        sa.UniqueConstraint("user_id", "idempotency_key", name="uq_executions_user_idempotency"),
    )
    op.create_index("idx_executions_user_status", "executions", ["user_id", "status"], unique=False)
    op.create_index("idx_executions_task", "executions", ["task_id"], unique=False)
    op.create_index("idx_executions_step", "executions", ["step_id"], unique=False)
    op.create_index("idx_executions_agent_version", "executions", ["agent_version_id"], unique=False)
    op.create_index("idx_executions_created_at", "executions", ["created_at"], unique=False)

    op.create_table(
        "policy_decisions",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("execution_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("policy_version", sa.Text(), nullable=False),
        sa.Column("decision", sa.Text(), nullable=False),
        sa.Column("risk_class", sa.Text(), nullable=False),
        sa.Column("resolved_target", sa.Text(), nullable=False),
        sa.Column("action_hash", sa.Text(), nullable=False),
        sa.Column("reason_codes", JSONBCompat, nullable=False),
        sa.Column("context_snapshot_json", JSONBCompat, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_policy_decisions_execution_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_policy_decisions_execution_id", "policy_decisions", ["execution_id"], unique=False
    )
    op.create_index(
        "idx_policy_decisions_user_created",
        "policy_decisions",
        ["user_id", "created_at"],
        unique=False,
    )

    op.create_table(
        "approvals",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("execution_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("request_sequence", sa.Integer(), server_default="1", nullable=False),
        sa.Column("action_hash", sa.Text(), nullable=False),
        sa.Column("action_summary_json", JSONBCompat, nullable=False),
        sa.Column("risk_class", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="pending", nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("decision_reason", sa.Text(), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("consumed_by_attempt", sa.Integer(), nullable=True),
        sa.CheckConstraint(
            "status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_by = user_id)",
            name="ck_approvals_owner_only_decision",
        ),
        sa.CheckConstraint(
            "consumed_at IS NULL OR (status = 'approved' AND consumed_by_attempt IS NOT NULL)",
            name="ck_approvals_consumed_requires_approved",
        ),
        sa.ForeignKeyConstraint(
            ["decided_by"],
            ["users.id"],
            deferrable=True,
            initially="DEFERRED",
            name="fk_approvals_decided_by_user",
        ),
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_approvals_execution_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "execution_id", "request_sequence", name="uq_approvals_execution_sequence"
        ),
        sa.UniqueConstraint(
            "execution_id", "consumed_by_attempt", name="uq_approvals_execution_consumed_attempt"
        ),
    )
    op.create_index(
        "uq_approvals_one_pending_per_execution",
        "approvals",
        ["execution_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
        sqlite_where=sa.text("status = 'pending'"),
    )
    op.create_index(
        "uq_approvals_one_unconsumed_approved_per_execution",
        "approvals",
        ["execution_id"],
        unique=True,
        postgresql_where=sa.text("status = 'approved' AND consumed_at IS NULL"),
        sqlite_where=sa.text("status = 'approved' AND consumed_at IS NULL"),
    )
    op.create_index("idx_approvals_user_status", "approvals", ["user_id", "status"], unique=False)
    op.create_index("idx_approvals_execution_id", "approvals", ["execution_id"], unique=False)
    op.create_index("idx_approvals_expires_at", "approvals", ["expires_at"], unique=False)
    op.create_index("idx_approvals_action_hash", "approvals", ["action_hash"], unique=False)

    op.create_table(
        "tool_invocations",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("execution_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("attempt", sa.Integer(), server_default="1", nullable=False),
        sa.Column("tool_name", sa.Text(), nullable=False),
        sa.Column("tool_version", sa.Text(), nullable=False),
        sa.Column("execution_location", sa.Text(), nullable=False),
        sa.Column("input_hash", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("exit_code", sa.Integer(), nullable=True),
        sa.Column("result_reference", sa.Text(), nullable=True),
        sa.Column("output_bytes", sa.Integer(), server_default="0", nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=True),
        sa.Column("error_code", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_tool_invocations_execution_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_tool_invocations_execution_id", "tool_invocations", ["execution_id"], unique=False
    )
    op.create_index(
        "idx_tool_invocations_tool_status",
        "tool_invocations",
        ["tool_name", "status"],
        unique=False,
    )

    op.create_table(
        "execution_artifacts",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("execution_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("filename", sa.Text(), nullable=False),
        sa.Column("media_type", sa.Text(), nullable=False),
        sa.Column("sha256", sa.Text(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("storage_key", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_execution_artifacts_execution_owner",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_execution_artifacts_execution_id",
        "execution_artifacts",
        ["execution_id"],
        unique=False,
    )
    op.create_index(
        "idx_execution_artifacts_user_id", "execution_artifacts", ["user_id"], unique=False
    )

    # Seed M3 RBAC permissions & role mappings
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
            for code, desc, resource, action in _M3_PERMISSIONS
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
            for role_name, perm_codes in _M3_ROLE_PERM_MAP.items()
            for perm_code in perm_codes
        ],
    )


def downgrade() -> None:
    bind = op.get_bind()
    m3_perm_ids = [_perm_uuid(code) for code, _, _, _ in _M3_PERMISSIONS]
    m3_codes = [code for code, _, _, _ in _M3_PERMISSIONS]

    rp_table = sa.table("role_permissions", sa.column("permission_id", sa.Uuid(as_uuid=True)))
    perms_table = sa.table("permissions", sa.column("code", sa.Text()))
    bind.execute(sa.delete(rp_table).where(rp_table.c.permission_id.in_(m3_perm_ids)))
    bind.execute(sa.delete(perms_table).where(perms_table.c.code.in_(m3_codes)))

    op.drop_index("idx_execution_artifacts_user_id", table_name="execution_artifacts")
    op.drop_index("idx_execution_artifacts_execution_id", table_name="execution_artifacts")
    op.drop_table("execution_artifacts")

    op.drop_index("idx_tool_invocations_tool_status", table_name="tool_invocations")
    op.drop_index("idx_tool_invocations_execution_id", table_name="tool_invocations")
    op.drop_table("tool_invocations")

    op.drop_index("idx_approvals_action_hash", table_name="approvals")
    op.drop_index("idx_approvals_expires_at", table_name="approvals")
    op.drop_index("idx_approvals_execution_id", table_name="approvals")
    op.drop_index("idx_approvals_user_status", table_name="approvals")
    op.drop_index("uq_approvals_one_unconsumed_approved_per_execution", table_name="approvals")
    op.drop_index("uq_approvals_one_pending_per_execution", table_name="approvals")
    op.drop_table("approvals")

    op.drop_index("idx_policy_decisions_user_created", table_name="policy_decisions")
    op.drop_index("idx_policy_decisions_execution_id", table_name="policy_decisions")
    op.drop_table("policy_decisions")

    op.drop_index("idx_executions_created_at", table_name="executions")
    op.drop_index("idx_executions_agent_version", table_name="executions")
    op.drop_index("idx_executions_step", table_name="executions")
    op.drop_index("idx_executions_task", table_name="executions")
    op.drop_index("idx_executions_user_status", table_name="executions")
    op.drop_table("executions")

    op.drop_index("idx_user_workspaces_user_device", table_name="user_workspaces")
    op.drop_table("user_workspaces")

    op.drop_index("idx_devices_user_status", table_name="devices")
    op.drop_table("devices")

    op.drop_index("idx_tool_definitions_enabled", table_name="tool_definitions")
    op.drop_index("idx_tool_definitions_name", table_name="tool_definitions")
    op.drop_table("tool_definitions")
