"""Transactional email provider abstraction."""

from abc import ABC, abstractmethod

from pydantic import BaseModel, EmailStr


class EmailDeliveryError(Exception):
    """Raised when an email provider fails to send a message."""


class EmailMessage(BaseModel):
    """Normalized outbound email message."""

    to: EmailStr
    subject: str
    html_body: str
    text_body: str
    reply_to: EmailStr | None = None


class EmailSendResult(BaseModel):
    """Normalized email delivery confirmation."""

    provider: str
    message_id: str
    accepted: bool = True


class EmailProvider(ABC):
    """Abstract provider for transactional emails."""

    provider_name: str

    @abstractmethod
    async def send_email(self, message: EmailMessage) -> EmailSendResult:
        """Send an email message."""

    @abstractmethod
    async def health_check(self) -> bool:
        """Check whether email provider configuration is ready."""
