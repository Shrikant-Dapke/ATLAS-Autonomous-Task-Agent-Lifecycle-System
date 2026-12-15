"""M2 RBAC, user credentials, preferences, and account security events.

Revision ID: 0002_m2_rbac_user_management
Revises: 0001_m1_foundation_auth
Create Date: 2026-12-15 00:00:00.000000
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0002_m2_rbac_user_management"
down_revision: str | Sequence[str] | None = "0001_m1_foundation_auth"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSONBCompat = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

_ROLES: list[tuple[str, str]] = [
    ("SUPER_ADMIN", "Full platform control including role assignment and user deletion"),
    ("ADMIN", "User moderation, session revocation, role inspection, and audit log access"),
    ("USER", "Standard authenticated ATLAS user"),
]

_PERMISSIONS: list[tuple[str, str, str, str]] = [
    ("profile:read:own", "Read own user profile", "profile", "read"),
    ("profile:update:own", "Update own user profile", "profile", "update"),
    ("settings:read:own", "Read own account preferences", "settings", "read"),
    ("settings:update:own", "Update own account preferences", "settings", "update"),
    ("sessions:read:own", "View own active and recent sessions", "sessions", "read"),
    ("sessions:revoke:own", "Revoke own sessions", "sessions", "revoke"),
    ("security_events:read:own", "View own account security event log", "security_events", "read"),
    ("account:deactivate:own", "Deactivate own account", "account", "deactivate"),
    ("account:delete:own", "Request deletion of own account", "account", "delete"),
    ("users:list", "List user accounts", "users", "list"),
    ("users:read", "View user account details", "users", "read"),
    ("users:update_status", "Update user account status", "users", "update_status"),
    ("users:revoke_sessions", "Revoke sessions for a user", "users", "revoke_sessions"),
    ("roles:read", "View RBAC roles and permissions", "roles", "read"),
    ("audit:read", "View system audit logs", "audit", "read"),
    ("security_events:read:any", "View any user's security events", "security_events", "read_any"),
    ("users:manage_roles", "Assign and remove user roles", "users", "manage_roles"),
    ("users:delete", "Delete or anonymize user accounts", "users", "delete"),
    ("roles:manage", "Manage role definitions and permissions", "roles", "manage"),
    ("system:manage", "Manage system-wide administrative configuration", "system", "manage"),
]

_USER_PERMS = [
    "profile:read:own",
    "profile:update:own",
    "settings:read:own",
    "settings:update:own",
    "sessions:read:own",
    "sessions:revoke:own",
    "security_events:read:own",
    "account:deactivate:own",
    "account:delete:own",
]

_ADMIN_ONLY_PERMS = [
    "users:list",
    "users:read",
    "users:update_status",
    "users:revoke_sessions",
    "roles:read",
    "audit:read",
    "security_events:read:any",
]

_SUPER_ADMIN_ONLY_PERMS = [
    "users:manage_roles",
    "users:delete",
    "roles:manage",
    "system:manage",
]

_ROLE_PERM_MAP: dict[str, list[str]] = {
    "USER": _USER_PERMS,
    "ADMIN": _USER_PERMS + _ADMIN_ONLY_PERMS,
    "SUPER_ADMIN": _USER_PERMS + _ADMIN_ONLY_PERMS + _SUPER_ADMIN_ONLY_PERMS,
}


def _role_uuid(name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:role:{name}")


def _perm_uuid(code: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:perm:{code}")


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("account_status", sa.Text(), server_default="active", nullable=False),
    )
    op.add_column("users", sa.Column("bio", sa.Text(), nullable=True))
    op.add_column(
        "users",
        sa.Column("timezone", sa.Text(), server_default="UTC", nullable=False),
    )
    op.add_column(
        "users",
        sa.Column("locale", sa.Text(), server_default="en-US", nullable=False),
    )
    op.add_column("users", sa.Column("deactivated_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "users", sa.Column("deletion_requested_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "users", sa.Column("deletion_scheduled_for", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("users", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("idx_users_account_status", "users", ["account_status"], unique=False)

    op.create_table(
        "roles",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("is_system", sa.Boolean(), server_default=sa.true(), nullable=False),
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
        sa.UniqueConstraint("name"),
    )

    op.create_table(
        "permissions",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("code", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("resource", sa.Text(), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code"),
    )

    op.create_table(
        "role_permissions",
        sa.Column("role_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("permission_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.ForeignKeyConstraint(["permission_id"], ["permissions.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["role_id"], ["roles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("role_id", "permission_id"),
    )

    op.create_table(
        "user_roles",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("role_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("assigned_by", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["assigned_by"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["role_id"], ["roles.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "role_id", name="uq_user_roles_user_role"),
    )
    op.create_index("idx_user_roles_user_id", "user_roles", ["user_id"], unique=False)
    op.create_index("idx_user_roles_role_id", "user_roles", ["role_id"], unique=False)

    op.create_table(
        "user_credentials",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column(
            "password_algorithm", sa.Text(), server_default="argon2id", nullable=False
        ),
        sa.Column("password_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "must_change_password", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
        sa.Column("mfa_enabled", sa.Boolean(), server_default=sa.false(), nullable=False),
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
        sa.UniqueConstraint("user_id"),
    )
    op.create_index(
        "idx_user_credentials_user_id", "user_credentials", ["user_id"], unique=False
    )

    op.create_table(
        "user_preferences",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("theme", sa.Text(), server_default="system", nullable=False),
        sa.Column(
            "email_notifications", sa.Boolean(), server_default=sa.true(), nullable=False
        ),
        sa.Column(
            "security_alerts_email", sa.Boolean(), server_default=sa.true(), nullable=False
        ),
        sa.Column(
            "product_updates_email", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
        sa.Column(
            "default_autonomy_level", sa.Text(), server_default="assisted", nullable=False
        ),
        sa.Column(
            "default_execution_location", sa.Text(), server_default="hybrid", nullable=False
        ),
        sa.Column(
            "data_sharing_opt_in", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
        sa.Column("extra_settings", JSONBCompat, nullable=True),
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
        sa.UniqueConstraint("user_id"),
    )
    op.create_index(
        "idx_user_preferences_user_id", "user_preferences", ["user_id"], unique=False
    )

    op.create_table(
        "account_security_events",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("event_type", sa.Text(), nullable=False),
        sa.Column("severity", sa.Text(), server_default="info", nullable=False),
        sa.Column("ip_address", sa.Text(), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("metadata", JSONBCompat, nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_security_events_user_created",
        "account_security_events",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "idx_security_events_type", "account_security_events", ["event_type"], unique=False
    )

    # Seed roles, permissions, and role_permissions
    roles_table = sa.table(
        "roles",
        sa.column("id", sa.Uuid(as_uuid=True)),
        sa.column("name", sa.Text()),
        sa.column("description", sa.Text()),
        sa.column("is_system", sa.Boolean()),
    )
    op.bulk_insert(
        roles_table,
        [
            {"id": _role_uuid(name), "name": name, "description": desc, "is_system": True}
            for name, desc in _ROLES
        ],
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
            for code, desc, resource, action in _PERMISSIONS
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
            for role_name, perm_codes in _ROLE_PERM_MAP.items()
            for perm_code in perm_codes
        ],
    )

    # Backfill existing M1 users with USER role, user_credentials, and user_preferences
    bind = op.get_bind()
    existing_users = bind.execute(
        sa.text("SELECT id, password_hash, is_active FROM users")
    ).fetchall()
    if existing_users:
        users_table = sa.table(
            "users",
            sa.column("id", sa.Uuid(as_uuid=True)),
            sa.column("account_status", sa.Text()),
        )
        user_role_id = _role_uuid("USER")
        ur_rows = []
        cred_rows = []
        pref_rows = []
        for row in existing_users:
            uid = row[0] if isinstance(row[0], uuid.UUID) else uuid.UUID(str(row[0]))
            has_pw = row[1] is not None
            is_active = bool(row[2])
            if not is_active:
                bind.execute(
                    sa.update(users_table)
                    .where(
                        users_table.c.id == uid,
                        users_table.c.account_status == "active",
                    )
                    .values(account_status="deactivated")
                )
            ur_rows.append({"id": uuid.uuid4(), "user_id": uid, "role_id": user_role_id})
            cred_rows.append(
                {
                    "id": uuid.uuid4(),
                    "user_id": uid,
                    "password_algorithm": "argon2id",
                    "must_change_password": False,
                    "mfa_enabled": False,
                }
            )
            if has_pw:
                cred_rows[-1]["password_algorithm"] = "argon2id"
            pref_rows.append({"id": uuid.uuid4(), "user_id": uid})

        op.bulk_insert(
            sa.table(
                "user_roles",
                sa.column("id", sa.Uuid(as_uuid=True)),
                sa.column("user_id", sa.Uuid(as_uuid=True)),
                sa.column("role_id", sa.Uuid(as_uuid=True)),
            ),
            ur_rows,
        )
        op.bulk_insert(
            sa.table(
                "user_credentials",
                sa.column("id", sa.Uuid(as_uuid=True)),
                sa.column("user_id", sa.Uuid(as_uuid=True)),
                sa.column("password_algorithm", sa.Text()),
                sa.column("must_change_password", sa.Boolean()),
                sa.column("mfa_enabled", sa.Boolean()),
            ),
            cred_rows,
        )
        op.bulk_insert(
            sa.table(
                "user_preferences",
                sa.column("id", sa.Uuid(as_uuid=True)),
                sa.column("user_id", sa.Uuid(as_uuid=True)),
            ),
            pref_rows,
        )


def downgrade() -> None:
    op.drop_index("idx_security_events_type", table_name="account_security_events")
    op.drop_index("idx_security_events_user_created", table_name="account_security_events")
    op.drop_table("account_security_events")

    op.drop_index("idx_user_preferences_user_id", table_name="user_preferences")
    op.drop_table("user_preferences")

    op.drop_index("idx_user_credentials_user_id", table_name="user_credentials")
    op.drop_table("user_credentials")

    op.drop_index("idx_user_roles_role_id", table_name="user_roles")
    op.drop_index("idx_user_roles_user_id", table_name="user_roles")
    op.drop_table("user_roles")

    op.drop_table("role_permissions")
    op.drop_table("permissions")
    op.drop_table("roles")

    op.drop_index("idx_users_account_status", table_name="users")
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_column("deleted_at")
        batch_op.drop_column("deletion_scheduled_for")
        batch_op.drop_column("deletion_requested_at")
        batch_op.drop_column("deactivated_at")
        batch_op.drop_column("locale")
        batch_op.drop_column("timezone")
        batch_op.drop_column("bio")
        batch_op.drop_column("account_status")
