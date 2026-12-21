"""Pytest fixtures for ATLAS backend tests."""

from collections.abc import AsyncIterator
from pathlib import Path

import fakeredis.aioredis
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from atlas.auth.oauth_google import GoogleUserInfo
from atlas.core.config import Settings
from atlas.db.models import Base
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.main import create_app


class FakeGoogleOAuthClient:
    """Deterministic fake Google OAuth 2.0 client for tests."""

    def __init__(self) -> None:
        self.next_user = GoogleUserInfo(
            sub="google-sub-12345",
            email="google.user@example.com",
            email_verified=True,
            name="Google User",
            picture="https://example.com/avatar.png",
        )
        self.last_code_verifier: str | None = None
        self.last_code_challenge: str | None = None

    def build_authorization_url(
        self,
        *,
        state: str,
        code_challenge: str,
        nonce: str,
        redirect_uri: str | None = None,
    ) -> str:
        self.last_code_challenge = code_challenge
        return (
            "https://accounts.google.com/o/oauth2/v2/auth"
            f"?state={state}&code_challenge={code_challenge}&nonce={nonce}"
        )

    async def exchange_code_and_verify(
        self,
        *,
        code: str,
        code_verifier: str,
        expected_nonce: str,
        redirect_uri: str | None = None,
    ) -> GoogleUserInfo:
        self.last_code_verifier = code_verifier
        return self.next_user.model_copy(update={"nonce": expected_nonce})


@pytest.fixture
def test_settings(tmp_path: Path) -> Settings:
    """Isolated settings for unit and API tests."""
    db_file = tmp_path / "atlas_test.db"
    return Settings(
        app_env="test",
        app_debug=True,
        log_level="WARNING",
        database_url=f"sqlite+aiosqlite:///{db_file.as_posix()}",
        redis_url="redis://localhost:6379/15",
        jwt_secret_key="test-jwt-secret-key-at-least-32-bytes-long",
        rate_limit_enabled=True,
        rate_limit_auth_requests=100,
        rate_limit_auth_window_seconds=60,
        email_provider="mock",
        google_client_id="test-google-client-id",
        google_client_secret="test-google-client-secret",
        google_redirect_uri="http://localhost:3000/auth/callback/google",
        gemini_api_key="test-gemini-key",
        artifacts_dir=str(tmp_path / "artifacts"),
        knowledge_dir=str(tmp_path / "knowledge"),
    )


@pytest.fixture
async def test_engine(test_settings: Settings) -> AsyncIterator[AsyncEngine]:
    """Create schema on a fresh async SQLite engine per test."""
    engine = create_engine(test_settings.database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest.fixture
async def db_session(test_engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    """Provide an AsyncSession bound to test_engine."""
    factory: async_sessionmaker[AsyncSession] = create_session_factory(test_engine)
    async with factory() as session:
        yield session


@pytest.fixture
async def fake_redis() -> AsyncIterator[fakeredis.aioredis.FakeRedis]:
    """Provide an isolated in-memory async Redis instance."""
    client = fakeredis.aioredis.FakeRedis(decode_responses=True)
    try:
        yield client
    finally:
        await client.aclose()


@pytest.fixture
def email_outbox() -> InMemoryEmailProvider:
    return InMemoryEmailProvider()


@pytest.fixture
def fake_google_oauth() -> FakeGoogleOAuthClient:
    return FakeGoogleOAuthClient()


@pytest.fixture
async def app_client(
    test_settings: Settings,
    test_engine: AsyncEngine,
    fake_redis: fakeredis.aioredis.FakeRedis,
    email_outbox: InMemoryEmailProvider,
    fake_google_oauth: FakeGoogleOAuthClient,
) -> AsyncIterator[AsyncClient]:
    """FastAPI app + HTTPX AsyncClient wired with test DB, FakeRedis, Email, and OAuth."""
    app = create_app(test_settings)
    factory = create_session_factory(test_engine)

    app.state.settings = test_settings
    app.state.db_engine = test_engine
    app.state.session_factory = factory
    app.state.redis = fake_redis
    app.state.email_provider = email_outbox
    app.state.google_oauth_client = fake_google_oauth

    async def _override_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client
