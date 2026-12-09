"""In-memory text extraction for uploaded PDF, DOCX, TXT, and Markdown files."""

from __future__ import annotations

import io

import docx
from pypdf import PdfReader
from pypdf.errors import PdfReadError

SUPPORTED_EXTENSIONS = frozenset({".pdf", ".docx", ".txt", ".md"})


class ExtractionError(Exception):
    """Raised when text cannot be extracted from an uploaded document."""


def _extension_of(filename: str) -> str:
    """Return the lowercase file extension without touching the filesystem."""
    basename = filename.replace("\\", "/").rsplit("/", 1)[-1]
    if "." not in basename:
        return ""
    return "." + basename.rsplit(".", 1)[-1].lower()


def _extract_pdf(data: bytes) -> str:
    """Extract text page-by-page from a PDF byte buffer."""
    try:
        reader = PdfReader(io.BytesIO(data))
    except (PdfReadError, Exception) as exc:
        raise ExtractionError(f"Could not read PDF file: {exc}") from exc

    if reader.is_encrypted:
        raise ExtractionError("PDF is password-protected and cannot be read.")

    pages: list[str] = []
    for page_num, page in enumerate(reader.pages, start=1):
        try:
            text = (page.extract_text() or "").strip()
        except Exception as exc:
            raise ExtractionError(
                f"Failed to extract text from PDF page {page_num}: {exc}"
            ) from exc
        if text:
            pages.append(f"## Page {page_num}\n\n{text}")

    if not pages:
        raise ExtractionError(
            "PDF contains no extractable text; it may be scanned or image-only."
        )
    return "\n\n".join(pages)


def _heading_prefix(style_name: str | None) -> str:
    """Map a Word paragraph style name to a markdown heading prefix, or ''."""
    if not style_name:
        return ""
    if style_name == "Title":
        return "# "
    if style_name == "Subtitle":
        return "## "
    if style_name.startswith("Heading "):
        suffix = style_name.removeprefix("Heading ").strip()
        if suffix.isdigit():
            level = max(1, min(int(suffix), 6))
            return "#" * level + " "
        return "## "
    return ""


def _extract_docx(data: bytes) -> str:
    """Extract markdown-formatted text from a DOCX byte buffer."""
    try:
        document = docx.Document(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError(f"Could not read DOCX file: {exc}") from exc

    blocks: list[str] = []
    for paragraph in document.paragraphs:
        text = paragraph.text.strip()
        if not text:
            continue
        style_name = paragraph.style.name if paragraph.style is not None else None
        prefix = _heading_prefix(style_name)
        blocks.append(f"{prefix}{text}")

    if not blocks:
        raise ExtractionError("DOCX file contains no extractable text.")
    return "\n\n".join(blocks)


def _extract_plain_text(data: bytes) -> str:
    """Decode UTF-8 plain text or Markdown bytes."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ExtractionError(
            "File is not valid UTF-8 text and could not be decoded."
        ) from exc
    stripped = text.strip()
    if not stripped:
        raise ExtractionError("Uploaded file contains no extractable text.")
    return stripped


def extract_text(filename: str, data: bytes) -> str:
    """Extract markdown-friendly text from uploaded file bytes.

    Never writes uploaded bytes to disk and never treats ``filename`` as a
    filesystem path.

    Args:
        filename: Original filename used solely to determine file extension.
        data: Raw file bytes.

    Returns:
        Extracted text as markdown.

    Raises:
        ExtractionError: If the file is empty, unsupported, unreadable, or
            yields no extractable text.
    """
    if not data:
        raise ExtractionError("Uploaded file is empty.")

    ext = _extension_of(filename)
    if ext == ".pdf":
        return _extract_pdf(data)
    if ext == ".docx":
        return _extract_docx(data)
    if ext in {".txt", ".md"}:
        return _extract_plain_text(data)
    raise ExtractionError(
        f"Unsupported file extension '{ext or 'none'}'. "
        "Supported formats: .pdf, .docx, .txt, .md."
    )
