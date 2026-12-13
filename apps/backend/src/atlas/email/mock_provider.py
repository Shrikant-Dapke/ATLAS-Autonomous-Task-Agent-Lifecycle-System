"""In-memory email provider for tests and local offline development."""

import uuid

from atlas.core.logging import get_logger
from atlas.email.base import EmailMessage, EmailProvider, EmailSendResult

logger = get_logger(__name__)


class InMemoryEmailProvider(EmailProvider):
    """Captures outbound emails in memory without external network calls."""

    provider_name = "mock"

    def __init__(self) -> None:
        self.outbox: list[EmailMessage] = []

    async def send_email(self, message: EmailMessage) -> EmailSendResult:
        self.outbox.append(message)
        message_id = f"mock-{uuid.uuid4()}"
        logger.info("mock_email_recorded", message_id=message_id, subject=message.subject)
        return EmailSendResult(provider=self.provider_name, message_id=message_id, accepted=True)

    async def health_check(self) -> bool:
        return True
