"""Unit tests for M6 knowledge storage safety, UTF-8/PDF parsers, and chunker."""

from __future__ import annotations

import io
import uuid
from pathlib import Path

import pytest
from pypdf import PdfWriter

from atlas.core.errors import AtlasError, ConflictError, ValidationError
from atlas.knowledge.chunker import chunk_parsed_document
from atlas.knowledge.parser import parse_document_bytes
from atlas.knowledge.storage import KnowledgeStorage, sanitize_knowledge_filename


def _build_minimal_pdf(pages: list[str]) -> bytes:
    """Create a valid PDF bytes payload with selectable Helvetica text on each page."""
    writer = PdfWriter()
    for text in pages:
        page = writer.add_blank_page(width=612, height=792)
        escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream_data = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET".encode("latin-1")
        from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

        font_dict = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        font_ref = writer._add_object(font_dict)
        resources = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_ref})}
        )
        page[NameObject("/Resources")] = resources
        content = DecodedStreamObject()
        content.set_data(stream_data)
        content_ref = writer._add_object(content)
        page[NameObject("/Contents")] = content_ref

    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def test_storage_sanitization_traversal_protection_and_sha256_integrity(tmp_path: Path) -> None:
    store = KnowledgeStorage(tmp_path / "knowledge", max_bytes=1024)
    uid = uuid.uuid4()
    doc_id = uuid.uuid4()

    assert sanitize_knowledge_filename("../../etc/passwd") == "passwd"
    assert sanitize_knowledge_filename("..\\..\\Windows\\win.ini") == "win.ini"
    assert sanitize_knowledge_filename("...") == "document.txt"

    # Absolute path and traversal escapes rejected
    for bad_key in ("/etc/passwd", "../escape.txt", f"{uid}/../../escape.txt", "a\x00b"):
        with pytest.raises(ValidationError) as exc:
            store.resolve_contained_path(bad_key)
        assert exc.value.code == "INVALID_KNOWLEDGE_PATH"

    # Empty and oversized rejected
    with pytest.raises(ValidationError) as exc_empty:
        store.write_document_bytes(user_id=uid, document_id=doc_id, filename="a.txt", data=b"")
    assert exc_empty.value.code == "EMPTY_DOCUMENT"

    with pytest.raises(AtlasError) as exc_big:
        store.write_document_bytes(
            user_id=uid, document_id=doc_id, filename="big.txt", data=b"x" * 1025
        )
    assert exc_big.value.status_code == 413

    # Write, verify integrity, detect tamper, and delete cleanly
    stored = store.write_document_bytes(
        user_id=uid,
        document_id=doc_id,
        filename="../notes/guide.md",
        data=b"# Guide\nHello world",
    )
    assert stored.filename == "guide.md"
    assert store.read_verified_bytes(stored.storage_key, expected_sha256=stored.sha256) == (
        b"# Guide\nHello world"
    )

    path = store.resolve_contained_path(stored.storage_key)
    path.write_bytes(b"TAMPERED")
    with pytest.raises(ConflictError) as exc_sha:
        store.read_verified_bytes(stored.storage_key, expected_sha256=stored.sha256)
    assert exc_sha.value.code == "DOCUMENT_INTEGRITY_ERROR"

    assert store.delete_file_best_effort(stored.storage_key) is True
    assert not path.exists()


@pytest.mark.asyncio
async def test_utf8_parsers_and_rejections() -> None:
    for fname, raw in (
        ("notes.md", b"# Title\n\nParagraph content."),
        ("info.txt", b"Plain text notes"),
        ("data.csv", b"col_a,col_b\n1,2\n3,4"),
        ("cfg.json", b'{"env": "dev"}'),
        ("script.py", b"def hello() -> str:\n    return 'world'\n"),
    ):
        parsed = await parse_document_bytes(raw, filename=fname)
        assert parsed.char_count > 0
        assert parsed.page_count == 1

    # Unsupported extension rejected
    with pytest.raises(ValidationError) as exc_ext:
        await parse_document_bytes(b"MZbinary", filename="malware.exe")
    assert exc_ext.value.code == "UNSUPPORTED_DOCUMENT_TYPE"

    # Invalid UTF-8 & embedded NUL bytes rejected
    with pytest.raises(ValidationError) as exc_utf8:
        await parse_document_bytes(b"\xff\xfe\xfd", filename="bad.txt")
    assert exc_utf8.value.code == "INVALID_UTF8_DOCUMENT"

    with pytest.raises(ValidationError) as exc_nul:
        await parse_document_bytes(b"hello\x00world", filename="nul.txt")
    assert exc_nul.value.code == "INVALID_UTF8_DOCUMENT"

    # Character limit enforced
    with pytest.raises(ValidationError) as exc_len:
        await parse_document_bytes(b"a" * 50, filename="long.txt", max_text_chars=20)
    assert exc_len.value.code == "DOCUMENT_TEXT_LIMIT_EXCEEDED"


@pytest.mark.asyncio
async def test_pdf_parser_extraction_magic_check_and_bounds() -> None:
    pdf_bytes = _build_minimal_pdf(["Page one ATLAS knowledge", "Page two security rules"])
    parsed = await parse_document_bytes(pdf_bytes, filename="handbook.pdf")
    assert parsed.media_type == "application/pdf"
    assert parsed.page_count == 2
    assert len(parsed.segments) == 2
    assert parsed.segments[0].page_number == 1
    assert "ATLAS knowledge" in parsed.segments[0].text
    assert "security rules" in parsed.segments[1].text

    # Spoofed PDF header rejected
    with pytest.raises(ValidationError) as exc_hdr:
        await parse_document_bytes(b"NOT_A_PDF_DATA", filename="fake.pdf")
    assert exc_hdr.value.code == "INVALID_PDF_HEADER"

    # Page cap enforced
    with pytest.raises(ValidationError) as exc_pages:
        await parse_document_bytes(pdf_bytes, filename="handbook.pdf", max_pdf_pages=1)
    assert exc_pages.value.code == "DOCUMENT_PAGE_LIMIT_EXCEEDED"

    # Extracted text cap enforced
    with pytest.raises(ValidationError) as exc_chars:
        await parse_document_bytes(pdf_bytes, filename="handbook.pdf", max_text_chars=10)
    assert exc_chars.value.code == "DOCUMENT_TEXT_LIMIT_EXCEEDED"


@pytest.mark.asyncio
async def test_chunker_headings_overlap_secret_redaction_and_chunk_cap() -> None:
    content = (
        "# Architecture\n\n"
        "Use modular services with clear boundaries.\n\n"
        "# Secrets\n\n"
        "Never leak api_key=mysecretvalue12345 in logs or vectors.\n\n"
        + ("Detailed specification line. " * 20)
    )
    parsed = await parse_document_bytes(content.encode("utf-8"), filename="spec.md")
    drafts = chunk_parsed_document(parsed, chunk_size=260, chunk_overlap=40, max_chunks=20)
    assert len(drafts) >= 3
    assert drafts[0].metadata.get("heading") == "Architecture"
    assert any(d.metadata.get("secrets_redacted") is True for d in drafts)
    assert all("mysecretvalue12345" not in d.content for d in drafts)
    assert any("[REDACTED]" in d.content for d in drafts)

    # Max chunks cap enforced
    with pytest.raises(ValidationError) as exc_cap:
        chunk_parsed_document(parsed, chunk_size=120, chunk_overlap=10, max_chunks=2)
    assert exc_cap.value.code == "DOCUMENT_CHUNK_LIMIT_EXCEEDED"
