"""Unit tests for real GoogleOAuthClient PKCE URL generation and code/ID token verification."""

from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from atlas.auth.oauth_google import GoogleOAuthClient
from atlas.core.config import Settings
from atlas.core.errors import AuthenticationError, ServiceUnavailableError


def _oauth_settings() -> Settings:
    return Settings(
        app_env="test",
        google_client_id="client-id-123",
        google_client_secret="client-secret-456",
        google_redirect_uri="http://localhost:3000/auth/callback/google",
    )


def test_build_authorization_url_includes_pkce_state_and_nonce() -> None:
    unconfigured = GoogleOAuthClient(Settings(app_env="test"))
    with pytest.raises(ServiceUnavailableError) as exc_info:
        unconfigured.build_authorization_url(state="s1", code_challenge="c1", nonce="n1")
    assert exc_info.value.code == "GOOGLE_OAUTH_NOT_CONFIGURED"

    client = GoogleOAuthClient(_oauth_settings())
    url = client.build_authorization_url(state="state-1", code_challenge="chal-1", nonce="nonce-1")
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    assert parsed.scheme == "https"
    assert qs["client_id"] == ["client-id-123"]
    assert qs["state"] == ["state-1"]
    assert qs["nonce"] == ["nonce-1"]
    assert qs["code_challenge"] == ["chal-1"]
    assert qs["code_challenge_method"] == ["S256"]


@pytest.mark.asyncio
async def test_exchange_code_and_verify_success_and_error_cases() -> None:
    def ok_handler(request: httpx.Request) -> httpx.Response:
        body = parse_qs(request.content.decode("utf-8"))
        assert body["code"] == ["auth-code"]
        assert body["code_verifier"] == ["verifier-123"]
        return httpx.Response(200, json={"id_token": "fake.jwt.token"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(ok_handler)) as http_client:
        oauth = GoogleOAuthClient(
            _oauth_settings(),
            http_client=http_client,
            id_token_verifier=lambda _tok, _req, _aud: {
                "iss": "https://accounts.google.com",
                "sub": "sub-999",
                "email": "user@example.com",
                "email_verified": True,
                "name": "Ada",
                "nonce": "nonce-ok",
            },
        )
        info = await oauth.exchange_code_and_verify(
            code="auth-code",
            code_verifier="verifier-123",
            expected_nonce="nonce-ok",
        )
        assert info.sub == "sub-999"
        assert info.email == "user@example.com"
        assert info.email_verified is True

        # Nonce mismatch
        with pytest.raises(AuthenticationError) as nonce_exc:
            await oauth.exchange_code_and_verify(
                code="auth-code",
                code_verifier="verifier-123",
                expected_nonce="wrong-nonce",
            )
        assert nonce_exc.value.code == "OAUTH_NONCE_MISMATCH"

        # Invalid issuer
        bad_iss_oauth = GoogleOAuthClient(
            _oauth_settings(),
            http_client=http_client,
            id_token_verifier=lambda _tok, _req, _aud: {
                "iss": "https://evil.example.com",
                "sub": "sub-999",
                "email": "user@example.com",
                "email_verified": True,
                "nonce": "nonce-ok",
            },
        )
        with pytest.raises(AuthenticationError) as iss_exc:
            await bad_iss_oauth.exchange_code_and_verify(
                code="auth-code",
                code_verifier="verifier-123",
                expected_nonce="nonce-ok",
            )
        assert iss_exc.value.code == "OAUTH_INVALID_ISSUER"

        # Verifier signature failure
        def raise_sig(_tok: str, _req: object, _aud: str) -> dict[str, object]:
            raise ValueError("Invalid signature")

        bad_sig_oauth = GoogleOAuthClient(
            _oauth_settings(),
            http_client=http_client,
            id_token_verifier=raise_sig,
        )
        with pytest.raises(AuthenticationError) as sig_exc:
            await bad_sig_oauth.exchange_code_and_verify(
                code="auth-code",
                code_verifier="verifier-123",
                expected_nonce="nonce-ok",
            )
        assert sig_exc.value.code == "OAUTH_INVALID_ID_TOKEN"

    # Non-2xx token exchange
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(400, json={"error": "bad_code"}))
    ) as err_client:
        err_oauth = GoogleOAuthClient(_oauth_settings(), http_client=err_client)
        with pytest.raises(AuthenticationError) as exch_exc:
            await err_oauth.exchange_code_and_verify(
                code="bad", code_verifier="v", expected_nonce="n"
            )
        assert exch_exc.value.code == "OAUTH_EXCHANGE_FAILED"

    # Missing id_token
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={"access_token": "x"}))
    ) as missing_client:
        missing_oauth = GoogleOAuthClient(_oauth_settings(), http_client=missing_client)
        with pytest.raises(AuthenticationError) as miss_exc:
            await missing_oauth.exchange_code_and_verify(
                code="c", code_verifier="v", expected_nonce="n"
            )
        assert miss_exc.value.code == "OAUTH_MISSING_ID_TOKEN"
