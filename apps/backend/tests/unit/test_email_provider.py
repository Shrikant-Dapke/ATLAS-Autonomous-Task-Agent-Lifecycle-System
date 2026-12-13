"""Unit tests for EmailProvider abstraction and ResendEmailProvider."""

import json

import httpx
import pytest

from atlas.email.base import EmailDeliveryError, EmailMessage
from atlas.email.resend_provider import ResendEmailProvider
from atlas.email.templates import build_verification_email


@pytest.mark.asyncio
async def test_resend_provider_sends_expected_request() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(200, json={"id": "re_123456"})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        provider = ResendEmailProvider(
            api_key="re_test_secret",
            from_address="ATLAS <noreply@atlas.dev>",
            client=client,
        )
        msg = build_verification_email("user@example.com", "verify-tok", "http://localhost:3000")
        result = await provider.send_email(msg)

    assert result.provider == "resend"
    assert result.message_id == "re_123456"
    assert result.accepted is True
    assert captured["url"] == "https://api.resend.com/emails"
    assert captured["auth"] == "Bearer re_test_secret"
    assert captured["body"]["to"] == ["user@example.com"]
    assert "verify-tok" in captured["body"]["text"]


@pytest.mark.asyncio
async def test_resend_provider_raises_on_api_error() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"message": "Invalid from address"})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        provider = ResendEmailProvider(
            api_key="re_test_secret",
            from_address="ATLAS <noreply@atlas.dev>",
            client=client,
        )
        with pytest.raises(EmailDeliveryError):
            await provider.send_email(
                EmailMessage(
                    to="user@example.com",
                    subject="Test",
                    html_body="<p>hi</p>",
                    text_body="hi",
                )
            )
