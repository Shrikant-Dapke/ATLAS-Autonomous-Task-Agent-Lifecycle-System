"""Transactional email templates for verification, password recovery, and security alerts."""

from html import escape
from urllib.parse import quote

from atlas.email.base import EmailMessage


def build_verification_email(to_email: str, token: str, frontend_url: str) -> EmailMessage:
    """Build email verification message containing single-use verification link."""
    base = frontend_url.rstrip("/")
    verify_url = f"{base}/verify-email?token={quote(token)}"
    safe_url = escape(verify_url)
    return EmailMessage(
        to=to_email,
        subject="Verify your ATLAS email address",
        html_body=(
            "<p>Welcome to ATLAS.</p>"
            f'<p>Verify your email address by opening <a href="{safe_url}">Verify Email</a>.</p>'
            f"<p>If the link does not work, use this token: <code>{escape(token)}</code></p>"
            "<p>This link expires in 24 hours and can only be used once.</p>"
        ),
        text_body=(
            "Welcome to ATLAS.\n\n"
            f"Verify your email address: {verify_url}\n"
            f"Verification token: {token}\n\n"
            "This link expires in 24 hours and can only be used once."
        ),
    )


def build_password_reset_email(to_email: str, token: str, frontend_url: str) -> EmailMessage:
    """Build password reset message containing single-use reset link."""
    base = frontend_url.rstrip("/")
    reset_url = f"{base}/reset-password?token={quote(token)}"
    safe_url = escape(reset_url)
    return EmailMessage(
        to=to_email,
        subject="Reset your ATLAS password",
        html_body=(
            "<p>A password reset was requested for your ATLAS account.</p>"
            f'<p>Reset your password here: <a href="{safe_url}">Reset Password</a></p>'
            f"<p>Reset token: <code>{escape(token)}</code></p>"
            "<p>This token expires in 30 minutes and can only be used once. "
            "If you did not request this, you can safely ignore this email.</p>"
        ),
        text_body=(
            "A password reset was requested for your ATLAS account.\n\n"
            f"Reset link: {reset_url}\n"
            f"Reset token: {token}\n\n"
            "This token expires in 30 minutes and can only be used once."
        ),
    )


def build_security_alert_email(to_email: str, event_summary: str) -> EmailMessage:
    """Build security notification email for password changes, revocations, and linking."""
    safe_summary = escape(event_summary)
    return EmailMessage(
        to=to_email,
        subject="ATLAS Security Notification",
        html_body=(
            "<p>Security notice for your ATLAS account:</p>"
            f"<p><strong>{safe_summary}</strong></p>"
            "<p>If you did not authorize this activity, immediately reset your password "
            "and revoke active sessions.</p>"
        ),
        text_body=(
            "Security notice for your ATLAS account:\n\n"
            f"{event_summary}\n\n"
            "If you did not authorize this activity, immediately reset your password "
            "and revoke active sessions."
        ),
    )
