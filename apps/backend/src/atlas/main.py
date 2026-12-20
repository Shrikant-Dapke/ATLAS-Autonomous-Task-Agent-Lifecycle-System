"""FastAPI application factory and lifespan management."""

import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from atlas.agents.service import AgentRegistryService
from atlas.api.router import api_v1_router
from atlas.auth.oauth_google import GoogleOAuthClient
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings, get_settings
from atlas.core.errors import register_exception_handlers
from atlas.core.logging import configure_logging, get_logger
from atlas.core.middleware import RequestIDMiddleware, SecurityHeadersMiddleware
from atlas.db.redis import close_redis, init_redis
from atlas.db.session import close_db, init_db
from atlas.email.factory import create_email_provider
from atlas.execution.artifacts import ArtifactStore
from atlas.providers.registry import create_default_provider_registry
from atlas.realtime.tickets import RealtimeConnectionRegistry
from atlas.tools.registry import ToolRegistry

logger = get_logger(__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create and configure the ATLAS FastAPI application."""
    cfg = settings or get_settings()
    configure_logging(cfg.log_level)

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI) -> AsyncIterator[None]:
        engine, session_factory = init_db(cfg.database_url)
        redis_client = init_redis(cfg.redis_url)

        bridge_manager = BridgeConnectionManager(
            presence_ttl_seconds=cfg.bridge_presence_ttl_seconds
        )
        tool_registry = ToolRegistry(bridge_manager=bridge_manager)
        artifact_store = ArtifactStore(cfg.artifacts_dir, max_bytes=cfg.artifact_max_bytes)
        arq_pool = None
        if cfg.app_env != "test":
            with contextlib.suppress(Exception):
                arq_pool = await create_pool(RedisSettings.from_dsn(cfg.redis_url))

        app_instance.state.settings = cfg
        app_instance.state.db_engine = engine
        app_instance.state.session_factory = session_factory
        app_instance.state.redis = redis_client
        app_instance.state.email_provider = create_email_provider(cfg)
        app_instance.state.google_oauth_client = GoogleOAuthClient(cfg)
        app_instance.state.provider_registry = create_default_provider_registry(cfg)
        app_instance.state.bridge_manager = bridge_manager
        app_instance.state.realtime_registry = RealtimeConnectionRegistry()
        app_instance.state.tool_registry = tool_registry
        app_instance.state.artifact_store = artifact_store
        app_instance.state.arq_pool = arq_pool

        with contextlib.suppress(Exception):
            async with session_factory() as db:
                await tool_registry.sync_to_db(db)
                await AgentRegistryService.ensure_builtin_agents_seeded(
                    db, tool_registry=tool_registry
                )
                await db.commit()

        logger.info("atlas_backend_started", env=cfg.app_env, version=cfg.app_version)
        try:
            yield
        finally:
            if arq_pool is not None:
                with contextlib.suppress(Exception):
                    await arq_pool.aclose()
            await close_redis()
            await close_db()
            logger.info("atlas_backend_stopped")

    application = FastAPI(
        title=cfg.app_name,
        version=cfg.app_version,
        docs_url="/docs" if cfg.app_env != "production" else None,
        redoc_url="/redoc" if cfg.app_env != "production" else None,
        lifespan=lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-CSRF-Token",
            "X-Request-ID",
        ],
        expose_headers=["X-Request-ID", "Retry-After"],
    )
    application.add_middleware(SecurityHeadersMiddleware)
    application.add_middleware(RequestIDMiddleware)
    register_exception_handlers(application)
    application.include_router(api_v1_router)

    return application


app = create_app()
