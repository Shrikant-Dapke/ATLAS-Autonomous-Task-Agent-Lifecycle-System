"""Email provider factory."""

from atlas.core.config import Settings
from atlas.email.base import EmailProvider
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.email.resend_provider import ResendEmailProvider


def create_email_provider(settings: Settings) -> EmailProvider:
    """Instantiate configured email provider."""
    if settings.email_provider == "resend":
        return ResendEmailProvider(
            api_key=settings.resend_api_key,
            from_address=settings.email_from,
            hmac_key=settings.get_effective_rate_limit_hmac_key(),
        )
    return InMemoryEmailProvider()
