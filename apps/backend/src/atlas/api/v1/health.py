"""Health and readiness endpoints."""

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from atlas.api.deps import get_app_settings
from atlas.core.config import Settings
from atlas.db.redis import check_redis_health
from atlas.db.session import check_database_health

router = APIRouter(tags=["health"])


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    environment: str


class ComponentStatus(BaseModel):
    status: str
    detail: str | None = None


class ReadyResponse(BaseModel):
    status: str
    components: dict[str, ComponentStatus]


@router.get("/health", response_model=HealthResponse)
async def health(settings: Settings = Depends(get_app_settings)) -> HealthResponse:
    """Liveness endpoint."""
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        version=settings.app_version,
        environment=settings.app_env,
    )


@router.get("/ready", response_model=ReadyResponse)
async def ready(
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> JSONResponse:
    """Readiness endpoint verifying PostgreSQL and Redis connectivity."""
    engine = getattr(request.app.state, "db_engine", None)
    redis_client = getattr(request.app.state, "redis", None)

    db_ok, db_detail = await check_database_health(engine, allow_global_fallback=False)
    redis_ok, redis_detail = await check_redis_health(redis_client, allow_global_fallback=False)

    sanitize_details = settings.app_env in ("staging", "production")
    safe_db_detail = "unavailable" if (sanitize_details and not db_ok) else db_detail
    safe_redis_detail = "unavailable" if (sanitize_details and not redis_ok) else redis_detail

    is_ready = db_ok and redis_ok
    payload = ReadyResponse(
        status="ready" if is_ready else "degraded",
        components={
            "database": ComponentStatus(status="ok" if db_ok else "error", detail=safe_db_detail),
            "redis": ComponentStatus(
                status="ok" if redis_ok else "error", detail=safe_redis_detail
            ),
        },
    )
    return JSONResponse(
        status_code=status.HTTP_200_OK if is_ready else status.HTTP_503_SERVICE_UNAVAILABLE,
        content=payload.model_dump(),
    )
