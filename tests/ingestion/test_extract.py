"""Tests for in-memory text extraction (.pdf, .docx, .txt, .md)."""

from __future__ import annotations

import io

import docx
import pytest
from pypdf import PdfWriter

from rag_project.ingestion.extract import (
    ExtractionError,
    convert_docx_to_pdf,
    extract_text,
)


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


def test_convert_docx_to_pdf_renders_paginated_text() -> None:
    """DOCX files convert cleanly to paginated in-memory PDFs preserving table order."""
    import pymupdf

    doc = docx.Document()
    doc.add_heading("Quarterly Results", level=1)
    doc.add_paragraph("Refusal accuracy reached 0.971 across 35 questions.")
    tbl = doc.add_table(rows=2, cols=2)
    tbl.cell(0, 0).text = "Metric"
    tbl.cell(0, 1).text = "Value"
    tbl.cell(1, 0).text = "Kora-Moss"
    tbl.cell(1, 1).text = "VSL-09"
    doc.add_heading("Trailing Section", level=2)

    buf = io.BytesIO()
    doc.save(buf)

    md_text = extract_text("results.docx", buf.getvalue())
    assert "| Metric | Value |" in md_text
    assert "| Kora-Moss | VSL-09 |" in md_text
    assert md_text.index("Quarterly Results") < md_text.index("Kora-Moss") < md_text.index("Trailing Section")

    pdf_bytes = convert_docx_to_pdf(buf.getvalue())
    assert pdf_bytes.startswith(b"%PDF")
    opened = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        assert len(opened) >= 1
        page = opened[0]
        page_text = page.get_text("text")
        assert "Quarterly Results" in page_text
        assert "0.971" in page_text
        # Confirm table renders above trailing heading (preserving body order)
        tbl_rect = page.search_for("Kora-Moss")[0]
        trail_rect = page.search_for("Trailing Section")[0]
        assert tbl_rect.y0 < trail_rect.y0
    finally:
        opened.close()
