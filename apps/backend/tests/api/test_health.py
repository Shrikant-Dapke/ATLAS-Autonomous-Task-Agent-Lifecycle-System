"""API tests for /api/v1/health and /api/v1/ready endpoints."""

import pytest
from httpx import ASGITransport, AsyncClient

from atlas.core.config import Settings
from atlas.main import create_app


@pytest.mark.asyncio
async def test_health_and_ready_ok(app_client: AsyncClient) -> None:
    health_res = await app_client.get("/api/v1/health")
    assert health_res.status_code == 200
    assert health_res.json()["status"] == "ok"
    assert "X-Request-ID" in health_res.headers

    ready_res = await app_client.get("/api/v1/ready")
    assert ready_res.status_code == 200
    data = ready_res.json()
    assert data["status"] == "ready"
    assert data["components"]["database"]["status"] == "ok"
    assert data["components"]["redis"]["status"] == "ok"


@pytest.mark.asyncio
async def test_ready_returns_503_when_dependencies_unhealthy() -> None:
    app = create_app(Settings(app_env="test", log_level="WARNING"))
    app.state.db_engine = None
    app.state.redis = None

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get("/api/v1/ready")
        assert res.status_code == 503
        data = res.json()
        assert data["status"] == "degraded"
        assert data["components"]["database"]["status"] == "error"
        assert data["components"]["redis"]["status"] == "error"
