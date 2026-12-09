"""In-memory text extraction for uploaded PDF, DOCX, TXT, and Markdown files."""

from __future__ import annotations

import io
import logging
from collections.abc import Callable

import docx
import pymupdf  # type: ignore[import-untyped]

SUPPORTED_EXTENSIONS = frozenset({".pdf", ".docx", ".txt", ".md"})
logger = logging.getLogger(__name__)

VisionExtractor = Callable[[bytes, int], str]


class ExtractionError(Exception):
    """Raised when text cannot be extracted from an uploaded document."""


def _extension_of(filename: str) -> str:
    """Return the lowercase file extension without touching the filesystem."""
    basename = filename.replace("\\", "/").rsplit("/", 1)[-1]
    if "." not in basename:
        return ""
    return "." + basename.rsplit(".", 1)[-1].lower()


def _clean_text(text: str) -> str:
    """Strip null bytes and normalize non-breaking spaces."""
    return text.replace("\x00", "").replace("\xa0", " ").strip()


def _page_needs_ocr(raw_text: str, has_visuals: bool) -> bool:
    """Detect scanned/image pages or garbled custom-font math glyphs."""
    if "\x00" in raw_text or "\ufffd" in raw_text:
        return True
    non_ws = len("".join(raw_text.split()))
    return non_ws < 40 and has_visuals


def _extract_pdf(
    data: bytes,
    vision_extractor: VisionExtractor | None = None,
    max_ocr_pages: int = 12,
) -> str:
    """Extract layout-ordered text per page, with optional multimodal OCR fallback."""
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise ExtractionError(f"Could not read PDF file: {exc}") from exc

    try:
        if doc.is_encrypted:
            raise ExtractionError("PDF is password-protected and cannot be read.")

        pages: list[str] = []
        ocr_used = 0

        for page_num in range(1, len(doc) + 1):
            page = doc[page_num - 1]
            try:
                raw_text = str(page.get_text("text", sort=True) or "")
            except Exception as exc:
                raise ExtractionError(
                    f"Failed to extract text from PDF page {page_num}: {exc}"
                ) from exc

            has_visuals = bool(page.get_images() or len(page.get_drawings()) > 5)
            cleaned = _clean_text(raw_text)

            if (
                vision_extractor is not None
                and ocr_used < max_ocr_pages
                and _page_needs_ocr(raw_text, has_visuals)
            ):
                try:
                    pixmap = page.get_pixmap(dpi=150)
                    png_bytes = bytes(pixmap.tobytes("png"))
                    ocr_text = _clean_text(vision_extractor(png_bytes, page_num))
                    if ocr_text:
                        cleaned = ocr_text
                    ocr_used += 1
                except Exception as exc:  # noqa: BLE001  # Best-effort OCR fallback
                    logger.warning(
                        "Vision OCR fallback failed on page %d: %s",
                        page_num,
                        type(exc).__name__,
                    )

            if cleaned:
                pages.append(f"## Page {page_num}\n\n{cleaned}")

        if not pages:
            raise ExtractionError(
                "PDF contains no extractable text; it may be scanned or image-only."
            )
        return "\n\n".join(pages)
    finally:
        doc.close()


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
        text = _clean_text(paragraph.text)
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
    stripped = _clean_text(text)
    if not stripped:
        raise ExtractionError("Uploaded file contains no extractable text.")
    return stripped


def extract_text(
    filename: str,
    data: bytes,
    vision_extractor: VisionExtractor | None = None,
    max_ocr_pages: int = 12,
) -> str:
    """Extract markdown-friendly text from uploaded file bytes.

    Never writes uploaded bytes to disk and never treats ``filename`` as a
    filesystem path.

    Args:
        filename: Original filename used solely to determine file extension.
        data: Raw file bytes.
        vision_extractor: Optional ``(png_bytes, page_num) -> markdown`` callback
            for scanned pages or garbled math glyphs.
        max_ocr_pages: Maximum number of PDF pages sent through ``vision_extractor``.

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
        return _extract_pdf(
            data, vision_extractor=vision_extractor, max_ocr_pages=max_ocr_pages
        )
    if ext == ".docx":
        return _extract_docx(data)
    if ext in {".txt", ".md"}:
        return _extract_plain_text(data)
    raise ExtractionError(
        f"Unsupported file extension '{ext or 'none'}'. "
        "Supported formats: .pdf, .docx, .txt, .md."
    )
