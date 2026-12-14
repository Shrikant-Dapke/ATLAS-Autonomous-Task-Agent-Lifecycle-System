"""Unit tests for real GoogleOAuthClient PKCE URL generation and code/ID token verification."""

import threading
import time
from types import SimpleNamespace
from unittest.mock import MagicMock
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from google.auth import exceptions as google_auth_exceptions
from requests import exceptions as requests_exceptions

from atlas.auth.oauth_google import GoogleOAuthClient, _BoundedGoogleRequest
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
    assert "access_type" not in qs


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

    # Malformed JSON response from Google token endpoint -> OAUTH_EXCHANGE_FAILED
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text="<html>error</html>"))
    ) as bad_json_client:
        bad_json_oauth = GoogleOAuthClient(_oauth_settings(), http_client=bad_json_client)
        with pytest.raises(AuthenticationError) as json_exc:
            await bad_json_oauth.exchange_code_and_verify(
                code="c", code_verifier="v", expected_nonce="n"
            )
        assert json_exc.value.code == "OAUTH_EXCHANGE_FAILED"


@pytest.mark.asyncio
async def test_google_id_token_verification_runs_off_event_loop() -> None:
    main_tid = threading.get_ident()
    verifier_tids: list[int] = []

    def verifier(_tok: str, _req: object, _aud: str) -> dict[str, object]:
        verifier_tids.append(threading.get_ident())
        time.sleep(0.02)
        return {
            "iss": "https://accounts.google.com",
            "sub": "sub-offloop",
            "email": "offloop@example.com",
            "email_verified": True,
            "nonce": "nonce-thread",
        }

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={"id_token": "tok"}))
    ) as client:
        oauth = GoogleOAuthClient(_oauth_settings(), http_client=client, id_token_verifier=verifier)
        info = await oauth.exchange_code_and_verify(
            code="c", code_verifier="v", expected_nonce="nonce-thread"
        )
        assert info.sub == "sub-offloop"
        assert len(verifier_tids) == 1
        assert verifier_tids[0] != main_tid


@pytest.mark.asyncio
async def test_google_oauth_bounded_socket_timeout_transport_error_and_strict_verified() -> None:
    # 1) _BoundedGoogleRequest clamps missing or oversized timeouts to <= 10.0s
    recorded_timeouts: list[float | None] = []

    def fake_session_request(method: str, url: str, **kwargs: object) -> SimpleNamespace:
        recorded_timeouts.append(kwargs.get("timeout"))  # type: ignore[arg-type]
        return SimpleNamespace(status_code=200, headers={}, content=b"{}")

    mock_session = MagicMock()
    mock_session.request.side_effect = fake_session_request
    bounded_req = _BoundedGoogleRequest(session=mock_session)
    bounded_req("https://www.googleapis.com/oauth2/v3/certs")
    bounded_req("https://www.googleapis.com/oauth2/v3/certs", timeout=120.0)
    bounded_req("https://www.googleapis.com/oauth2/v3/certs", timeout=3.5)
    assert recorded_timeouts == [10.0, 10.0, 3.5]

    # 2) TransportError / RequestException maps to 503 OAUTH_PROVIDER_UNREACHABLE
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={"id_token": "tok"}))
    ) as client:
        for raised in (
            google_auth_exceptions.TransportError("network reset"),
            requests_exceptions.ReadTimeout("certs socket timed out"),
        ):

            def raise_transport(
                _tok: str, _req: object, _aud: str, err: Exception = raised
            ) -> dict[str, object]:
                raise err

            oauth = GoogleOAuthClient(
                _oauth_settings(), http_client=client, id_token_verifier=raise_transport
            )
            with pytest.raises(ServiceUnavailableError) as exc_info:
                await oauth.exchange_code_and_verify(
                    code="c", code_verifier="v", expected_nonce="n"
                )
            assert exc_info.value.code == "OAUTH_PROVIDER_UNREACHABLE"

        # 3) Non-boolean email_verified ("false" string, 1 int) is never coerced to True
        for raw_verified in ("false", "true", 1, None):
            non_bool_oauth = GoogleOAuthClient(
                _oauth_settings(),
                http_client=client,
                id_token_verifier=lambda _tok, _req, _aud, rv=raw_verified: {
                    "iss": "https://accounts.google.com",
                    "sub": "sub-strict",
                    "email": "strict@example.com",
                    "email_verified": rv,
                    "nonce": "n",
                },
            )
            info = await non_bool_oauth.exchange_code_and_verify(
                code="c", code_verifier="v", expected_nonce="n"
            )
            assert info.email_verified is False
