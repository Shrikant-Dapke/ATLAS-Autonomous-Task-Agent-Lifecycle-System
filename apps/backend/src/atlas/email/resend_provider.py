"""Resend transactional email provider (backend-only credentials)."""

import hashlib

import httpx

from atlas.auth.security import hmac_identifier
from atlas.core.logging import get_logger
from atlas.email.base import EmailDeliveryError, EmailMessage, EmailProvider, EmailSendResult

logger = get_logger(__name__)


def _recipient_digest(email: str, hmac_key: str | None = None) -> str:
    normalized = email.strip().lower()
    if hmac_key:
        return hmac_identifier(normalized, hmac_key)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


class ResendEmailProvider(EmailProvider):
    """Sends transactional emails via Resend REST API."""

    provider_name = "resend"
    API_URL = "https://api.resend.com/emails"

    def __init__(
        self,
        api_key: str,
        from_address: str,
        client: httpx.AsyncClient | None = None,
        hmac_key: str | None = None,
    ) -> None:
        if not api_key:
            raise ValueError("RESEND_API_KEY must be configured for ResendEmailProvider")
        self._api_key = api_key
        self._from_address = from_address
        self._client = client
        self._hmac_key = hmac_key

    async def send_email(self, message: EmailMessage) -> EmailSendResult:
        payload: dict[str, object] = {
            "from": self._from_address,
            "to": [str(message.to)],
            "subject": message.subject,
            "html": message.html_body,
            "text": message.text_body,
        }
        if message.reply_to:
            payload["reply_to"] = str(message.reply_to)

        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }

        try:
            if self._client is not None:
                response = await self._client.post(self.API_URL, json=payload, headers=headers)
            else:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    response = await client.post(self.API_URL, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            logger.error("resend_request_failed", error=str(exc))
            raise EmailDeliveryError(f"Resend network error: {exc}", retryable=True) from exc

        if response.status_code >= 400:
            retryable = response.status_code == 429 or response.status_code >= 500
            logger.error(
                "resend_delivery_rejected",
                status_code=response.status_code,
                retryable=retryable,
            )
            raise EmailDeliveryError(
                f"Resend API returned HTTP {response.status_code}",
                retryable=retryable,
            )

        try:
            data = response.json()
        except ValueError as exc:
            logger.error("resend_invalid_json_response", status_code=response.status_code)
            raise EmailDeliveryError(
                "Resend API returned malformed JSON response", retryable=False
            ) from exc

        if not isinstance(data, dict):
            logger.error("resend_unexpected_payload_type", payload_type=type(data).__name__)
            raise EmailDeliveryError(
                "Resend API returned unexpected response payload", retryable=False
            )

        message_id = str(data.get("id", ""))
        logger.info(
            "resend_email_sent",
            message_id=message_id,
            recipient_hash=_recipient_digest(str(message.to), self._hmac_key),
        )
        return EmailSendResult(provider=self.provider_name, message_id=message_id, accepted=True)

    async def health_check(self) -> bool:
        return bool(self._api_key and self._from_address)
