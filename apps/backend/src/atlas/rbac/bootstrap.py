"""Out-of-band CLI utility for bootstrapping or updating a user's RBAC role."""

import argparse
import asyncio
import sys

import sqlalchemy as sa

from atlas.auth.models import User
from atlas.auth.security import normalize_email
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService


async def assign_role_to_email(
    *, email: str, role: RoleName, settings: Settings | None = None
) -> list[str]:
    """Promote or assign an explicit role to an existing active user by email."""
    cfg = settings or Settings()
    engine = create_engine(cfg.database_url)
    factory = create_session_factory(engine)
    try:
        async with factory() as db:
            norm_email = normalize_email(email)
            user = await db.scalar(
                sa.select(User)
                .where(User.email == norm_email)
                .with_for_update(key_share=True)
                .execution_options(populate_existing=True)
            )
            if user is None:
                raise LookupError(f"User not found: {norm_email}")
            if not user.is_active or user.account_status != "active":
                raise RuntimeError(
                    f"User {norm_email} is not active (status={user.account_status})"
                )

            roles_to_set = [role]
            if role != RoleName.USER:
                roles_to_set.append(RoleName.USER)
            assigned = await RBACService.set_user_roles(
                db,
                actor_id=None,
                target_user_id=user.id,
                role_names=roles_to_set,
            )
            await db.commit()
            return assigned
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Assign an ATLAS RBAC role to an existing user account."
    )
    parser.add_argument("--email", required=True, help="Target user email address")
    parser.add_argument(
        "--role",
        default=RoleName.SUPER_ADMIN.value,
        choices=[r.value for r in RoleName],
        help="Role to assign (default: SUPER_ADMIN)",
    )
    args = parser.parse_args(argv)
    assigned = asyncio.run(assign_role_to_email(email=args.email, role=RoleName(args.role)))
    print(f"Assigned roles {assigned} to {normalize_email(args.email)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
