"""Health and readiness endpoints."""

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from atlas.core.config import get_settings
from atlas.db.redis import check_redis_health, get_redis_client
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
async def health() -> HealthResponse:
    """Liveness endpoint."""
    settings = get_settings()
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        version=settings.app_version,
        environment=settings.app_env,
    )


@router.get("/ready", response_model=ReadyResponse)
async def ready(request: Request) -> JSONResponse:
    """Readiness endpoint verifying PostgreSQL and Redis connectivity."""
    engine = getattr(request.app.state, "db_engine", None)
    redis_client = getattr(request.app.state, "redis", None) or get_redis_client()

    db_ok, db_detail = await check_database_health(engine)
    redis_ok, redis_detail = await check_redis_health(redis_client)

    is_ready = db_ok and redis_ok
    payload = ReadyResponse(
        status="ready" if is_ready else "degraded",
        components={
            "database": ComponentStatus(status="ok" if db_ok else "error", detail=db_detail),
            "redis": ComponentStatus(status="ok" if redis_ok else "error", detail=redis_detail),
        },
    )
    return JSONResponse(
        status_code=status.HTTP_200_OK if is_ready else status.HTTP_503_SERVICE_UNAVAILABLE,
        content=payload.model_dump(),
    )
