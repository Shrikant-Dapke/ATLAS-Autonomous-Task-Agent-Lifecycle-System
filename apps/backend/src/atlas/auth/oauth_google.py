"""Google OAuth 2.0 client with PKCE and ID token verification."""

import asyncio
import hmac
from collections.abc import Callable
from typing import Any, Protocol
from urllib.parse import urlencode

import httpx
import requests
from google.auth import exceptions as google_auth_exceptions
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
from pydantic import BaseModel, EmailStr
from requests import exceptions as requests_exceptions

from atlas.core.config import Settings
from atlas.core.errors import AuthenticationError, ServiceUnavailableError


class GoogleUserInfo(BaseModel):
    """Verified identity claims extracted from Google ID Token."""

    sub: str
    email: EmailStr
    email_verified: bool
    name: str | None = None
    picture: str | None = None
    nonce: str | None = None


class GoogleOAuthClientProtocol(Protocol):
    """Protocol for Google OAuth exchange & ID verification (enables clean testing)."""

    def build_authorization_url(
        self,
        *,
        state: str,
        code_challenge: str,
        nonce: str,
        redirect_uri: str | None = None,
    ) -> str:
        ...

    async def exchange_code_and_verify(
        self,
        *,
        code: str,
        code_verifier: str,
        expected_nonce: str,
        redirect_uri: str | None = None,
    ) -> GoogleUserInfo:
        ...


class _BoundedGoogleRequest(google_requests.Request):
    """google.auth HTTP Request adapter that enforces a hard ceiling on socket timeout."""

    MAX_TIMEOUT_SECONDS = 10.0

    def __call__(
        self,
        url: str,
        method: str = "GET",
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
        **kwargs: Any,
    ) -> Any:
        bounded_timeout = (
            self.MAX_TIMEOUT_SECONDS
            if timeout is None
            else min(float(timeout), self.MAX_TIMEOUT_SECONDS)
        )
        return super().__call__(
            url,
            method=method,
            body=body,
            headers=headers,
            timeout=bounded_timeout,
            **kwargs,
        )


class GoogleOAuthClient:
    """Real Google OAuth 2.0 Authorization Code + PKCE client."""

    AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
    TOKEN_URL = "https://oauth2.googleapis.com/token"
    VALID_ISSUERS = ("https://accounts.google.com", "accounts.google.com")

    def __init__(
        self,
        settings: Settings,
        http_client: httpx.AsyncClient | None = None,
        id_token_verifier: Callable[[str, Any, str], dict[str, Any]] | None = None,
    ) -> None:
        self._settings = settings
        self._http_client = http_client
        self._id_token_verifier = id_token_verifier or google_id_token.verify_oauth2_token

    def _ensure_configured(self) -> None:
        if not self._settings.google_client_id or not self._settings.google_client_secret:
            raise ServiceUnavailableError(
                message="Google OAuth is not configured on this server",
                code="GOOGLE_OAUTH_NOT_CONFIGURED",
            )

    def build_authorization_url(
        self,
        *,
        state: str,
        code_challenge: str,
        nonce: str,
        redirect_uri: str | None = None,
    ) -> str:
        self._ensure_configured()
        params = {
            "client_id": self._settings.google_client_id,
            "redirect_uri": redirect_uri or self._settings.google_redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "nonce": nonce,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        }
        return f"{self.AUTH_URL}?{urlencode(params)}"

    def _verify_sync_id_token(self, raw_id_token: str) -> dict[str, Any]:
        session = requests.Session()
        try:
            transport_request = _BoundedGoogleRequest(session=session)
            return self._id_token_verifier(
                raw_id_token,
                transport_request,
                self._settings.google_client_id,
            )
        finally:
            session.close()

    async def exchange_code_and_verify(
        self,
        *,
        code: str,
        code_verifier: str,
        expected_nonce: str,
        redirect_uri: str | None = None,
    ) -> GoogleUserInfo:
        self._ensure_configured()
        payload = {
            "client_id": self._settings.google_client_id,
            "client_secret": self._settings.google_client_secret,
            "code": code,
            "code_verifier": code_verifier,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri or self._settings.google_redirect_uri,
        }

        try:
            if self._http_client is not None:
                token_resp = await self._http_client.post(self.TOKEN_URL, data=payload)
            else:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    token_resp = await client.post(self.TOKEN_URL, data=payload)
        except httpx.HTTPError as exc:
            raise ServiceUnavailableError(
                message="Unable to reach Google OAuth token endpoint",
                code="OAUTH_PROVIDER_UNREACHABLE",
            ) from exc

        if token_resp.status_code >= 400:
            raise AuthenticationError(
                message="Google authorization code exchange failed",
                code="OAUTH_EXCHANGE_FAILED",
            )

        try:
            token_data = token_resp.json()
        except ValueError as exc:
            raise AuthenticationError(
                message="Google token response was not valid JSON",
                code="OAUTH_EXCHANGE_FAILED",
            ) from exc

        if not isinstance(token_data, dict):
            raise AuthenticationError(
                message="Unexpected Google token response format",
                code="OAUTH_EXCHANGE_FAILED",
            )

        raw_id_token = token_data.get("id_token")
        if not isinstance(raw_id_token, str) or not raw_id_token:
            raise AuthenticationError(
                message="Google response did not include an ID token",
                code="OAUTH_MISSING_ID_TOKEN",
            )

        try:
            claims = await asyncio.wait_for(
                asyncio.to_thread(self._verify_sync_id_token, raw_id_token),
                timeout=10.0,
            )
        except TimeoutError as exc:
            raise ServiceUnavailableError(
                message="Google ID token verification timed out",
                code="OAUTH_VERIFICATION_TIMEOUT",
            ) from exc
        except (google_auth_exceptions.TransportError, requests_exceptions.RequestException) as exc:
            raise ServiceUnavailableError(
                message="Unable to reach Google ID token verification certificates",
                code="OAUTH_PROVIDER_UNREACHABLE",
            ) from exc
        except Exception as exc:
            raise AuthenticationError(
                message="Invalid Google ID token",
                code="OAUTH_INVALID_ID_TOKEN",
            ) from exc

        if not isinstance(claims, dict) or claims.get("iss") not in self.VALID_ISSUERS:
            raise AuthenticationError(
                message="Invalid Google token issuer",
                code="OAUTH_INVALID_ISSUER",
            )

        token_nonce = claims.get("nonce")
        if not isinstance(token_nonce, str) or not hmac.compare_digest(token_nonce, expected_nonce):
            raise AuthenticationError(
                message="OAuth nonce mismatch",
                code="OAUTH_NONCE_MISMATCH",
            )

        sub = claims.get("sub")
        email = claims.get("email")
        if not isinstance(sub, str) or not sub or not isinstance(email, str) or not email:
            raise AuthenticationError(
                message="Google ID token missing required subject or email claims",
                code="OAUTH_INVALID_ID_TOKEN",
            )

        try:
            return GoogleUserInfo(
                sub=sub,
                email=email,
                email_verified=claims.get("email_verified") is True,
                name=claims.get("name"),
                picture=claims.get("picture"),
                nonce=token_nonce,
            )
        except ValueError as exc:
            raise AuthenticationError(
                message="Google ID token contained malformed profile claims",
                code="OAUTH_INVALID_ID_TOKEN",
            ) from exc
