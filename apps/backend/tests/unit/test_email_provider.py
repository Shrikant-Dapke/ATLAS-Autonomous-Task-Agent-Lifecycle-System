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
async def test_resend_provider_raises_non_retryable_on_permanent_4xx() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"message": "Invalid from address"})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        provider = ResendEmailProvider(
            api_key="re_test_secret",
            from_address="ATLAS <noreply@atlas.dev>",
            client=client,
        )
        with pytest.raises(EmailDeliveryError) as exc_info:
            await provider.send_email(
                EmailMessage(
                    to="user@example.com",
                    subject="Test",
                    html_body="<p>hi</p>",
                    text_body="hi",
                )
            )
    assert exc_info.value.retryable is False


@pytest.mark.asyncio
async def test_resend_provider_retryable_on_429_and_guards_malformed_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def rate_limit_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"message": "Too many requests"})

    transport = httpx.MockTransport(rate_limit_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        provider = ResendEmailProvider(
            api_key="re_test_secret",
            from_address="ATLAS <noreply@atlas.dev>",
            client=client,
        )
        with pytest.raises(EmailDeliveryError) as exc_info:
            await provider.send_email(
                EmailMessage(
                    to="user@example.com",
                    subject="Test",
                    html_body="<p>hi</p>",
                    text_body="hi",
                )
            )
    assert exc_info.value.retryable is True

    # Verify non-JSON 200 response raises EmailDeliveryError (not raw JSONDecodeError)
    def html_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>not json</html>")

    async with httpx.AsyncClient(transport=httpx.MockTransport(html_handler)) as client:
        provider = ResendEmailProvider(
            api_key="re_test_secret",
            from_address="ATLAS <noreply@atlas.dev>",
            client=client,
        )
        with pytest.raises(EmailDeliveryError) as json_exc:
            await provider.send_email(
                EmailMessage(
                    to="user@example.com",
                    subject="Test",
                    html_body="<p>hi</p>",
                    text_body="hi",
                )
            )
    assert json_exc.value.retryable is False

    # Verify PII email is hashed (never plaintext) in resend_email_sent logs
    log_calls: list[dict[str, object]] = []

    def capture_info(event: str, **kwargs: object) -> None:
        log_calls.append({"event": event, **kwargs})

    monkeypatch.setattr("atlas.email.resend_provider.logger.info", capture_info)
    ok_transport = httpx.MockTransport(lambda _r: httpx.Response(200, json={"id": "re_ok"}))
    async with httpx.AsyncClient(transport=ok_transport) as client:
        provider = ResendEmailProvider(
            api_key="re_test_secret",
            from_address="ATLAS <noreply@atlas.dev>",
            client=client,
        )
        await provider.send_email(
            EmailMessage(
                to="secret-recipient@example.com",
                subject="Test",
                html_body="<p>hi</p>",
                text_body="hi",
            )
        )
    assert len(log_calls) == 1
    assert "to" not in log_calls[0]
    assert "secret-recipient@example.com" not in str(log_calls[0])
    assert "recipient_hash" in log_calls[0]
