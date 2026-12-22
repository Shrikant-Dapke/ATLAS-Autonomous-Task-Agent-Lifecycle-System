"""Deterministic heading/paragraph-aware document chunker with secret scrubbing."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from typing import Any

from atlas.core.errors import ValidationError
from atlas.knowledge.parser import ParsedDocument
from atlas.memory.embedding import scrub_memory_text

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")


@dataclass(frozen=True)
class DocumentChunkDraft:
    chunk_index: int
    content: str
    char_count: int
    sha256: str
    metadata: dict[str, Any]


def _split_long_block(block: str, *, chunk_size: int, chunk_overlap: int) -> list[str]:
    if len(block) <= chunk_size:
        return [block]
    step = max(1, chunk_size - chunk_overlap)
    pieces: list[str] = []
    start = 0
    total = len(block)
    while start < total:
        end = min(total, start + chunk_size)
        slice_text = block[start:end].strip()
        if slice_text:
            pieces.append(slice_text)
        if end >= total:
            break
        start += step
    return pieces


def _extract_heading(paragraph: str) -> str | None:
    first_line = paragraph.split("\n", 1)[0].strip()
    match = _HEADING_RE.match(first_line)
    return match.group(2).strip()[:120] if match else None


def chunk_parsed_document(
    parsed: ParsedDocument,
    *,
    chunk_size: int = 1000,
    chunk_overlap: int = 150,
    max_chunks: int = 500,
) -> list[DocumentChunkDraft]:
    """Split a parsed document deterministically while enforcing chunk bounds and redaction."""
    if chunk_size < 1:
        raise ValidationError(message="chunk_size must be positive.", code="VALIDATION_ERROR")
    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValidationError(
            message="chunk_overlap must be >= 0 and strictly less than chunk_size.",
            code="VALIDATION_ERROR",
        )

    raw_chunks: list[tuple[str, int | None, str | None]] = []
    active_heading: str | None = None

    for seg in parsed.segments:
        paragraphs = [p.strip() for p in re.split(r"\n{2,}", seg.text) if p.strip()]
        buffer = ""
        buffer_heading = active_heading

        for para in paragraphs:
            detected_heading = _extract_heading(para)
            if detected_heading is not None:
                # Start a fresh chunk at Markdown headings when current buffer has content.
                if buffer:
                    raw_chunks.append((buffer, seg.page_number, buffer_heading))
                    buffer = ""
                active_heading = detected_heading
                buffer_heading = active_heading

            if len(para) > chunk_size:
                if buffer:
                    raw_chunks.append((buffer, seg.page_number, buffer_heading))
                    buffer = ""
                for piece in _split_long_block(
                    para, chunk_size=chunk_size, chunk_overlap=chunk_overlap
                ):
                    raw_chunks.append((piece, seg.page_number, active_heading))
                continue

            candidate = f"{buffer}\n\n{para}" if buffer else para
            if len(candidate) <= chunk_size:
                buffer = candidate
            else:
                if buffer:
                    raw_chunks.append((buffer, seg.page_number, buffer_heading))
                overlap_tail = buffer[-chunk_overlap:].lstrip() if chunk_overlap > 0 else ""
                if overlap_tail and len(overlap_tail) + 2 + len(para) <= chunk_size:
                    buffer = f"{overlap_tail}\n\n{para}"
                else:
                    buffer = para
                buffer_heading = active_heading

        if buffer:
            raw_chunks.append((buffer, seg.page_number, buffer_heading))

    if not raw_chunks:
        raise ValidationError(
            message="Document produced no indexable text chunks.",
            code="EMPTY_DOCUMENT",
        )
    if len(raw_chunks) > max_chunks:
        raise ValidationError(
            message=f"Document exceeds maximum allowed chunk limit of {max_chunks}.",
            code="DOCUMENT_CHUNK_LIMIT_EXCEEDED",
            details={"max_chunks": max_chunks, "chunk_count": len(raw_chunks)},
        )

    drafts: list[DocumentChunkDraft] = []
    for idx, (raw_text, page_number, heading) in enumerate(raw_chunks):
        scrubbed, redacted = scrub_memory_text(raw_text)
        meta: dict[str, Any] = {}
        if page_number is not None:
            meta["page_number"] = page_number
        if heading:
            meta["heading"] = heading
        if redacted:
            meta["secrets_redacted"] = True

        digest = hashlib.sha256(scrubbed.encode("utf-8")).hexdigest()
        drafts.append(
            DocumentChunkDraft(
                chunk_index=idx,
                content=scrubbed,
                char_count=len(scrubbed),
                sha256=digest,
                metadata=meta,
            )
        )
    return drafts
