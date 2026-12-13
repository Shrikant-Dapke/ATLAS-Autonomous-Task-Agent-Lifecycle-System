"""API tests for auth edge cases: expiry, inactive users, email retries, and HMAC rate limits."""

import hashlib
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import fakeredis.aioredis
import pytest
import sqlalchemy as sa
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from atlas.auth.models import (
    EmailVerificationToken,
    PasswordResetToken,
    User,
    UserSession,
)
from atlas.auth.oauth_google import GoogleUserInfo
from atlas.auth.security import (
    DESKTOP_TRANSPORT_HEADER,
    DESKTOP_TRANSPORT_VALUE,
    generate_opaque_token,
    hash_token,
    hmac_identifier,
)
from atlas.core.config import Settings
from atlas.db.session import create_session_factory, get_db_session
from atlas.email.base import EmailDeliveryError, EmailMessage, EmailProvider, EmailSendResult
from atlas.main import create_app

DESKTOP_HEADERS = {DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE}


class UnexpectedErrorEmailProvider(EmailProvider):
    """Simulates unexpected non-EmailDeliveryError crash inside an email provider."""

    provider_name = "broken"

    async def send_email(self, message: EmailMessage) -> EmailSendResult:  # noqa: ARG002
        raise RuntimeError("Unexpected SDK crash")

    async def health_check(self) -> bool:
        return False


class FlakyEmailProvider(EmailProvider):
    """Email provider that fails `fail_count` times before succeeding."""

    provider_name = "flaky"

    def __init__(self, fail_count: int) -> None:
        self.fail_count = fail_count
        self.attempts = 0
        self.sent: list[EmailMessage] = []

    async def send_email(self, message: EmailMessage) -> EmailSendResult:
        self.attempts += 1
        if self.attempts <= self.fail_count:
            raise EmailDeliveryError(f"Transient failure #{self.attempts}")
        self.sent.append(message)
        return EmailSendResult(provider=self.provider_name, message_id="ok-after-retry")

    async def health_check(self) -> bool:
        return True


@pytest.mark.asyncio
async def test_expired_verification_reset_and_refresh_tokens(
    app_client: AsyncClient, db_session: AsyncSession
) -> None:
    reg = (
        await app_client.post(
            "/api/v1/auth/register",
            json={"email": "expiry@example.com", "password": "StrongPassword1"},
        )
    ).json()
    user_id = uuid.UUID(reg["user"]["id"])
    past = datetime.now(UTC) - timedelta(minutes=5)

    # Expired email verification token
    raw_verify = generate_opaque_token(32)
    db_session.add(
        EmailVerificationToken(
            user_id=user_id,
            email="expiry@example.com",
            token_hash=hash_token(raw_verify),
            expires_at=past,
        )
    )

    # Expired password reset token
    raw_reset = generate_opaque_token(32)
    db_session.add(
        PasswordResetToken(
            user_id=user_id,
            token_hash=hash_token(raw_reset),
            expires_at=past,
        )
    )

    # Expired desktop refresh session
    raw_refresh = generate_opaque_token(32)
    db_session.add(
        UserSession(
            user_id=user_id,
            refresh_token_hash=hash_token(raw_refresh),
            auth_method="desktop_password",
            expires_at=past,
        )
    )
    await db_session.commit()

    ver_res = await app_client.post("/api/v1/auth/verify-email", json={"token": raw_verify})
    assert ver_res.status_code == 401
    assert ver_res.json()["error"]["code"] == "VERIFICATION_TOKEN_EXPIRED"

    rst_res = await app_client.post(
        "/api/v1/auth/reset-password",
        json={"token": raw_reset, "new_password": "NewValidPassword1"},
    )
    assert rst_res.status_code == 401
    assert rst_res.json()["error"]["code"] == "RESET_TOKEN_EXPIRED"

    async with AsyncClient(
        transport=app_client._transport, base_url="http://testserver"
    ) as desk_client:
        ref_res = await desk_client.post(
            "/api/v1/auth/desktop/refresh",
            headers=DESKTOP_HEADERS,
            json={"refresh_token": raw_refresh},
        )
        assert ref_res.status_code == 401
        assert ref_res.json()["error"]["code"] == "REFRESH_TOKEN_EXPIRED"


@pytest.mark.asyncio
async def test_inactive_user_and_unverified_google_email_rejected(
    app_client: AsyncClient, db_session: AsyncSession, fake_google_oauth: Any
) -> None:
    reg = (
        await app_client.post(
            "/api/v1/auth/register",
            json={"email": "disabled@example.com", "password": "StrongPassword1"},
        )
    ).json()
    await db_session.execute(
        sa.update(User).where(User.email == "disabled@example.com").values(is_active=False)
    )
    await db_session.commit()

    login_res = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "disabled@example.com", "password": "StrongPassword1"},
    )
    assert login_res.status_code == 403
    assert login_res.json()["error"]["code"] == "ACCOUNT_DISABLED"

    me_res = await app_client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {reg['access_token']}"}
    )
    assert me_res.status_code == 403

    # Unverified email from Google OAuth must be rejected
    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-unverified-sub",
        email="unverified.google@example.com",
        email_verified=False,
        name="Unverified",
    )
    start = (await app_client.get("/api/v1/auth/oauth/google/start")).json()
    cb = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "code-unverified", "state": start["state"]},
    )
    assert cb.status_code == 403
    assert cb.json()["error"]["code"] == "OAUTH_EMAIL_UNVERIFIED"


@pytest.mark.asyncio
async def test_email_retry_succeeds_and_persistent_failure_does_not_mask_security_ops(
    test_settings: Settings,
    test_engine: AsyncEngine,
    fake_redis: fakeredis.aioredis.FakeRedis,
    fake_google_oauth: Any,
) -> None:
    # 1) Transient email outage: fails once, retry succeeds on attempt 2
    flaky_once = FlakyEmailProvider(fail_count=1)
    app = create_app(test_settings)
    factory = create_session_factory(test_engine)
    app.state.settings = test_settings
    app.state.db_engine = test_engine
    app.state.session_factory = factory
    app.state.redis = fake_redis
    app.state.email_provider = flaky_once
    app.state.google_oauth_client = fake_google_oauth

    async def _override_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg = await client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": "retry@example.com", "password": "StrongPassword1"},
        )
        assert reg.status_code == 201
        assert flaky_once.attempts == 2
        assert len(flaky_once.sent) == 1

        # 2) Permanent email failure (including unexpected RuntimeError) must NOT mask
        # 401 TOKEN_REUSE_DETECTED, registration commit, or OAuth link 200.
        app.state.email_provider = UnexpectedErrorEmailProvider()
        non_err_reg = await client.post(
            "/api/v1/auth/register",
            json={"email": "unexpected-email@example.com", "password": "StrongPassword1"},
        )
        assert non_err_reg.status_code == 201

        always_fail = FlakyEmailProvider(fail_count=99)
        app.state.email_provider = always_fail

        r1 = reg.json()["refresh_token"]
        async with AsyncClient(transport=transport, base_url="http://testserver") as desk_client:
            rotated = (
                await desk_client.post(
                    "/api/v1/auth/desktop/refresh",
                    headers=DESKTOP_HEADERS,
                    json={"refresh_token": r1},
                )
            ).json()

            reuse = await desk_client.post(
                "/api/v1/auth/desktop/refresh",
                headers=DESKTOP_HEADERS,
                json={"refresh_token": r1},
            )
            assert reuse.status_code == 401
            assert reuse.json()["error"]["code"] == "TOKEN_REUSE_DETECTED"

            # New token in family is still revoked even though alert email failed
            after_reuse = await desk_client.post(
                "/api/v1/auth/desktop/refresh",
                headers=DESKTOP_HEADERS,
                json={"refresh_token": rotated["refresh_token"]},
            )
            assert after_reuse.status_code == 401

        # Sign in fresh and link Google while email provider is completely down
        login = (
            await client.post(
                "/api/v1/auth/login",
                json={"email": "retry@example.com", "password": "StrongPassword1"},
            )
        ).json()
        fake_google_oauth.next_user = GoogleUserInfo(
            sub="google-sub-resilient",
            email="retry@example.com",
            email_verified=True,
        )
        link_start = (
            await client.get(
                "/api/v1/auth/oauth/google/start",
                headers={"Authorization": f"Bearer {login['access_token']}"},
            )
        ).json()
        linked = await client.get(
            "/api/v1/auth/oauth/google/callback",
            params={"code": "code-resilient", "state": link_start["state"]},
        )
        assert linked.status_code == 200


@pytest.mark.asyncio
async def test_keyed_hmac_per_email_rate_limit(
    test_settings: Settings,
    test_engine: AsyncEngine,
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    strict_settings = test_settings.model_copy(
        update={
            "rate_limit_auth_requests": 2,
            "rate_limit_auth_window_seconds": 60,
            "rate_limit_hmac_key": "dedicated-hmac-rate-limit-secret",
            "trusted_proxy_ips": ["127.0.0.1"],
        }
    )
    app = create_app(strict_settings)
    factory = create_session_factory(test_engine)
    app.state.settings = strict_settings
    app.state.db_engine = test_engine
    app.state.session_factory = factory
    app.state.redis = fake_redis

    async def _override_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        # Different spoofed client IPs via trusted proxy bypass IP bucket,
        # but normalized per-email HMAC bucket must block the 3rd request.
        r1 = await client.post(
            "/api/v1/auth/forgot-password",
            headers={"X-Forwarded-For": "198.51.100.1"},
            json={"email": "Target.User@Example.com"},
        )
        r2 = await client.post(
            "/api/v1/auth/forgot-password",
            headers={"X-Forwarded-For": "198.51.100.2"},
            json={"email": "target.user@example.com"},
        )
        r3 = await client.post(
            "/api/v1/auth/forgot-password",
            headers={"X-Forwarded-For": "198.51.100.3"},
            json={"email": "TARGET.USER@example.com"},
        )
        assert r1.status_code == 200
        assert r2.status_code == 200
        assert r3.status_code == 429
        assert r3.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"

        # Verify per-email HMAC rate limit on /login, /resend-verification, and /register
        for endpoint, suffix in (
            ("/api/v1/auth/login", "login"),
            ("/api/v1/auth/resend-verification", "resend_verification"),
            ("/api/v1/auth/register", "register"),
        ):
            payload: dict[str, str] = {"email": f"{suffix}@example.com"}
            if suffix in ("login", "register"):
                payload["password"] = "StrongPassword1"
            for attempt in range(3):
                res = await client.post(
                    endpoint,
                    headers={"X-Forwarded-For": f"198.51.100.{attempt + 10}"},
                    json=payload,
                )
                if attempt < 2:
                    assert res.status_code != 429
                else:
                    assert res.status_code == 429

    keys = await fake_redis.keys("rl:auth:forgot_password:email:*")
    assert len(keys) == 1
    expected_hmac = hmac_identifier("target.user@example.com", "dedicated-hmac-rate-limit-secret")
    plain_sha = hashlib.sha256(b"target.user@example.com").hexdigest()[:24]
    assert keys[0].endswith(expected_hmac)
    assert "target.user@example.com" not in keys[0]
    assert plain_sha not in keys[0]
