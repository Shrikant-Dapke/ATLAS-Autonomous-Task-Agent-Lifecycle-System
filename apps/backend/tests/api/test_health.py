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


@pytest.mark.asyncio
async def test_ready_isolates_app_state_from_global_singletons_and_sanitizes_prod() -> None:
    from atlas.db.redis import close_redis, init_redis
    from atlas.db.session import close_db, init_db

    # Simulate another test or lifespan having initialized global _engine / _redis_client
    init_db()
    init_redis("redis://localhost:6379/15")
    try:
        prod_settings = Settings(
            app_env="production",
            app_debug=False,
            jwt_secret_key="prod-secret-key-with-high-entropy-0123456789abcdef",
            rate_limit_enabled=True,
            rate_limit_hmac_key="prod-hmac-secret-key-with-entropy-0123456789",
            execution_input_encryption_key="prod-unique-exec-enc-key-at-least-32-bytes-long",
            cookie_secure=True,
            cors_origins=["https://app.atlas.example.com"],
            frontend_url="https://app.atlas.example.com",
            email_provider="mock",
        )
        app = create_app(prod_settings)
        app.state.settings = prod_settings
        app.state.db_engine = None
        app.state.redis = None

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            res = await client.get("/api/v1/ready")
            assert res.status_code == 503
            body = res.json()
            assert body["status"] == "degraded"
            assert body["components"]["database"] == {"status": "error", "detail": "unavailable"}
            assert body["components"]["redis"] == {"status": "error", "detail": "unavailable"}

        dev_settings = Settings(app_env="development", log_level="WARNING")
        dev_app = create_app(dev_settings)
        dev_app.state.settings = dev_settings
        dev_app.state.db_engine = None
        dev_app.state.redis = None

        async with AsyncClient(
            transport=ASGITransport(app=dev_app), base_url="http://test"
        ) as dev_client:
            dev_res = await dev_client.get("/api/v1/ready")
            assert dev_res.status_code == 503
            dev_body = dev_res.json()
            assert dev_body["components"]["database"]["detail"] == "Database engine not initialized"
            assert dev_body["components"]["redis"]["detail"] == "Redis client not initialized"
    finally:
        await close_redis()
        await close_db()
