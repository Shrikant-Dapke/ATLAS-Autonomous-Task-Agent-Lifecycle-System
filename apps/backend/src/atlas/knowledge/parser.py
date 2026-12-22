"""Bounded UTF-8 text and pypdf document parsers for Milestone 6 Knowledge ingestion."""

from __future__ import annotations

import asyncio
import io
from dataclasses import dataclass
from pathlib import Path

from pypdf import PdfReader

from atlas.core.errors import ValidationError

_PDF_MAGIC = b"%PDF-"
_PDF_PARSE_TIMEOUT_SECONDS = 15.0

ALLOWED_TEXT_MEDIA_TYPES: dict[str, str] = {
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".json": "application/json",
    ".py": "text/x-python",
    ".ts": "text/typescript",
    ".tsx": "text/typescript",
    ".js": "text/javascript",
    ".jsx": "text/javascript",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".toml": "application/toml",
    ".sql": "application/sql",
    ".html": "text/html",
    ".xml": "application/xml",
    ".log": "text/plain",
}
ALLOWED_PDF_EXTENSIONS = frozenset({".pdf"})

_MEDIA_TYPE_TO_EXT: dict[str, str] = {
    "text/markdown": ".md",
    "text/plain": ".txt",
    "text/csv": ".csv",
    "application/json": ".json",
    "text/x-python": ".py",
    "text/typescript": ".ts",
    "text/javascript": ".js",
    "application/yaml": ".yaml",
    "application/x-yaml": ".yaml",
    "application/toml": ".toml",
    "application/sql": ".sql",
    "text/html": ".html",
    "application/xml": ".xml",
    "text/xml": ".xml",
    "application/pdf": ".pdf",
}


@dataclass(frozen=True)
class ParsedSegment:
    text: str
    page_number: int | None = None


@dataclass(frozen=True)
class ParsedDocument:
    text: str
    segments: list[ParsedSegment]
    page_count: int
    char_count: int
    media_type: str


def resolve_supported_media_type(
    filename: str, declared_media_type: str | None = None
) -> tuple[str, str]:
    """Validate extension against allowlist and return normalized `(ext, media_type)`."""
    ext = Path(filename.replace("\\", "/").strip()).suffix.lower()
    if ext in ALLOWED_PDF_EXTENSIONS:
        return ext, "application/pdf"
    if ext in ALLOWED_TEXT_MEDIA_TYPES:
        return ext, ALLOWED_TEXT_MEDIA_TYPES[ext]

    if declared_media_type:
        base_mime = declared_media_type.split(";", 1)[0].strip().lower()
        mapped_ext = _MEDIA_TYPE_TO_EXT.get(base_mime)
        if mapped_ext == ".pdf":
            return ".pdf", "application/pdf"
        if mapped_ext in ALLOWED_TEXT_MEDIA_TYPES:
            return mapped_ext, ALLOWED_TEXT_MEDIA_TYPES[mapped_ext]

    raise ValidationError(
        message=(
            f"Unsupported document type '{ext or declared_media_type or 'unknown'}'. "
            "Allowed formats: Markdown, TXT, CSV, JSON, common code/config files, and PDF."
        ),
        code="UNSUPPORTED_DOCUMENT_TYPE",
    )


def _extract_pdf_sync(
    data: bytes,
    *,
    max_pages: int,
    max_text_chars: int,
) -> ParsedDocument:
    if not data.startswith(_PDF_MAGIC):
        raise ValidationError(
            message="File header does not match a valid PDF document.",
            code="INVALID_PDF_HEADER",
        )
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:
        raise ValidationError(
            message="Unable to read PDF structure; file may be malformed.",
            code="DOCUMENT_PARSE_ERROR",
        ) from exc

    if getattr(reader, "is_encrypted", False):
        raise ValidationError(
            message="Encrypted PDF documents are not supported for indexing.",
            code="DOCUMENT_PARSE_ERROR",
        )

    page_count = len(reader.pages)
    if page_count == 0:
        raise ValidationError(
            message="PDF document contains no pages.",
            code="EMPTY_DOCUMENT",
        )
    if page_count > max_pages:
        raise ValidationError(
            message=f"PDF exceeds maximum allowed page limit of {max_pages}.",
            code="DOCUMENT_PAGE_LIMIT_EXCEEDED",
            details={"max_pages": max_pages, "page_count": page_count},
        )

    segments: list[ParsedSegment] = []
    total_chars = 0
    for idx, page in enumerate(reader.pages, start=1):
        try:
            raw_text = page.extract_text() or ""
        except Exception as exc:
            raise ValidationError(
                message=f"Failed to extract text from PDF page {idx}.",
                code="DOCUMENT_PARSE_ERROR",
            ) from exc

        normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "").strip()
        if not normalized:
            continue
        total_chars += len(normalized)
        if total_chars > max_text_chars:
            raise ValidationError(
                message=f"Extracted PDF text exceeds limit of {max_text_chars} characters.",
                code="DOCUMENT_TEXT_LIMIT_EXCEEDED",
                details={"max_text_chars": max_text_chars},
            )
        segments.append(ParsedSegment(text=normalized, page_number=idx))

    if not segments:
        raise ValidationError(
            message="PDF document contains no extractable text.",
            code="EMPTY_DOCUMENT",
        )

    full_text = "\n\n".join(seg.text for seg in segments)
    return ParsedDocument(
        text=full_text,
        segments=segments,
        page_count=page_count,
        char_count=len(full_text),
        media_type="application/pdf",
    )


def parse_utf8_text_bytes(
    data: bytes,
    *,
    media_type: str,
    max_text_chars: int,
) -> ParsedDocument:
    """Strictly decode UTF-8 text bytes, rejecting binary NUL bytes and oversize text."""
    if b"\x00" in data:
        raise ValidationError(
            message="Binary content (NUL bytes) is not allowed in text documents.",
            code="INVALID_UTF8_DOCUMENT",
        )
    try:
        decoded = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValidationError(
            message="Document must be valid UTF-8 encoded text.",
            code="INVALID_UTF8_DOCUMENT",
        ) from exc

    normalized = decoded.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        raise ValidationError(
            message="Document contains no readable text content.",
            code="EMPTY_DOCUMENT",
        )
    if len(normalized) > max_text_chars:
        raise ValidationError(
            message=f"Document text exceeds limit of {max_text_chars} characters.",
            code="DOCUMENT_TEXT_LIMIT_EXCEEDED",
            details={"max_text_chars": max_text_chars, "char_count": len(normalized)},
        )

    return ParsedDocument(
        text=normalized,
        segments=[ParsedSegment(text=normalized, page_number=None)],
        page_count=1,
        char_count=len(normalized),
        media_type=media_type,
    )


async def parse_document_bytes(
    data: bytes,
    *,
    filename: str,
    declared_media_type: str | None = None,
    max_pdf_pages: int = 100,
    max_text_chars: int = 500_000,
) -> ParsedDocument:
    """Dispatch document parsing with strict format allowlist and PDF worker timeout."""
    ext, media_type = resolve_supported_media_type(filename, declared_media_type)
    if ext == ".pdf":
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    _extract_pdf_sync,
                    data,
                    max_pages=max_pdf_pages,
                    max_text_chars=max_text_chars,
                ),
                timeout=_PDF_PARSE_TIMEOUT_SECONDS,
            )
        except TimeoutError as exc:
            raise ValidationError(
                message="PDF text extraction timed out.",
                code="DOCUMENT_PARSE_TIMEOUT",
            ) from exc

    return parse_utf8_text_bytes(data, media_type=media_type, max_text_chars=max_text_chars)
