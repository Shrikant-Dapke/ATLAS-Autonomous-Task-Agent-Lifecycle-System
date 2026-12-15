"""FastAPI application factory and lifespan management."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from atlas.api.router import api_v1_router
from atlas.auth.oauth_google import GoogleOAuthClient
from atlas.core.config import Settings, get_settings
from atlas.core.errors import register_exception_handlers
from atlas.core.logging import configure_logging, get_logger
from atlas.core.middleware import RequestIDMiddleware, SecurityHeadersMiddleware
from atlas.db.redis import close_redis, init_redis
from atlas.db.session import close_db, init_db
from atlas.email.factory import create_email_provider
from atlas.providers.registry import create_default_provider_registry

logger = get_logger(__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create and configure the ATLAS FastAPI application."""
    cfg = settings or get_settings()
    configure_logging(cfg.log_level)

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI) -> AsyncIterator[None]:
        engine, session_factory = init_db(cfg.database_url)
        redis_client = init_redis(cfg.redis_url)

        app_instance.state.settings = cfg
        app_instance.state.db_engine = engine
        app_instance.state.session_factory = session_factory
        app_instance.state.redis = redis_client
        app_instance.state.email_provider = create_email_provider(cfg)
        app_instance.state.google_oauth_client = GoogleOAuthClient(cfg)
        app_instance.state.provider_registry = create_default_provider_registry(cfg)

        logger.info("atlas_backend_started", env=cfg.app_env, version=cfg.app_version)
        try:
            yield
        finally:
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
