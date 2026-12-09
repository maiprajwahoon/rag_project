"""Tests for in-memory text extraction (.pdf, .docx, .txt, .md)."""

from __future__ import annotations

import io

import docx
import pytest
from pypdf import PdfWriter

from rag_project.ingestion.extract import ExtractionError, extract_text


def test_extract_txt_and_md() -> None:
    """Plain text and markdown bytes decode cleanly without touching disk."""
    assert extract_text("notes.txt", b"Hello world\nLine two") == "Hello world\nLine two"
    assert (
        extract_text("subdir/../../readme.md", b"# Title\n\nBody text.")
        == "# Title\n\nBody text."
    )


def test_extract_docx_maps_headings() -> None:
    """DOCX Heading styles map to markdown # headings."""
    doc = docx.Document()
    doc.add_heading("Document Title", level=1)
    doc.add_paragraph("Introductory paragraph.")
    doc.add_heading("Details", level=2)
    doc.add_paragraph("More information here.")

    buf = io.BytesIO()
    doc.save(buf)

    text = extract_text("report.docx", buf.getvalue())
    assert "# Document Title" in text
    assert "## Details" in text
    assert "Introductory paragraph." in text
    assert "More information here." in text


def test_extract_empty_pdf_raises_scanned_error() -> None:
    """A PDF with blank pages raises ExtractionError noting it may be scanned."""
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)

    with pytest.raises(ExtractionError, match="scanned"):
        extract_text("scan.pdf", buf.getvalue())


def test_extract_unsupported_or_empty_errors() -> None:
    """Unsupported extensions and empty payloads raise ExtractionError."""
    with pytest.raises(ExtractionError):
        extract_text("notes.txt", b"")
    with pytest.raises(ExtractionError):
        extract_text("archive.zip", b"PK\x03\x04")
