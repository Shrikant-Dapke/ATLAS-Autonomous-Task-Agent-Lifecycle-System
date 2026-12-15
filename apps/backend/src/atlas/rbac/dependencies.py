"""Centralized RBAC and resource-ownership FastAPI dependencies."""

import uuid
from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import Depends

from atlas.api.deps import AuthContext, get_current_auth_context
from atlas.core.errors import AuthorizationError
from atlas.rbac.permissions import PermissionCode, RoleName


def require_permissions(
    *required: PermissionCode,
) -> Callable[..., Coroutine[Any, Any, AuthContext]]:
    """FastAPI dependency enforcing that the caller possesses all `required` permissions."""

    async def _dependency(
        auth: AuthContext = Depends(get_current_auth_context),
    ) -> AuthContext:
        missing = [perm.value for perm in required if perm.value not in auth.permissions]
        if missing:
            raise AuthorizationError(
                message="You do not have permission to perform this action.",
                code="INSUFFICIENT_PERMISSIONS",
                details={"missing_permissions": missing},
            )
        return auth

    return _dependency


def require_roles(
    *allowed: RoleName,
) -> Callable[..., Coroutine[Any, Any, AuthContext]]:
    """FastAPI dependency enforcing that the caller holds at least one of `allowed` roles."""

    allowed_values = {role.value for role in allowed}

    async def _dependency(
        auth: AuthContext = Depends(get_current_auth_context),
    ) -> AuthContext:
        if auth.roles.isdisjoint(allowed_values):
            raise AuthorizationError(
                message="Insufficient role privileges.",
                code="INSUFFICIENT_ROLE",
                details={"required_roles": sorted(allowed_values)},
            )
        return auth

    return _dependency


def assert_resource_owner_or_permission(
    auth: AuthContext,
    owner_id: uuid.UUID,
    *,
    fallback_permission: PermissionCode | None = None,
) -> None:
    """Enforce resource ownership unless caller holds `fallback_permission`."""
    if auth.user.id == owner_id:
        return
    if fallback_permission is not None and fallback_permission.value in auth.permissions:
        return
    raise AuthorizationError(
        message="You do not have access to this resource.",
        code="RESOURCE_ACCESS_DENIED",
    )
