"""In-memory text extraction for uploaded PDF, DOCX, TXT, and Markdown files."""

from __future__ import annotations

import io
import logging
import re
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import docx
import pymupdf  # type: ignore[import-untyped]
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph

SUPPORTED_EXTENSIONS = frozenset({".pdf", ".docx", ".txt", ".md"})
from rag_project.quota import QuotaExceededError

logger = logging.getLogger(__name__)
_DEFAULT_EXTRACT_WORKERS = 4
_DEFAULT_MAX_PDF_PAGES = 200
_DEFAULT_MAX_DOCX_UNCOMPRESSED_MB = 50

_INJECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "instruction_override",
        re.compile(
            r"\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b",
            re.IGNORECASE,
        ),
    ),
    (
        "system_prompt_probe",
        re.compile(
            r"\b(?:reveal|print|output|show)\s+(?:your\s+)?(?:system\s+prompt|api\s+key|secrets?)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "role_hijack",
        re.compile(
            r"(?:^\s*(?:system|developer|assistant)\s*:|<\s*/?\s*(?:system|document_data|instructions|prompt)\b|<\|im_start\|>)",
            re.IGNORECASE | re.MULTILINE,
        ),
    ),
)

VisionExtractor = Callable[[bytes, int], str]


def detect_prompt_injection(text: str) -> list[str]:
    """Flag suspicious prompt-injection patterns in document text without modifying it."""
    if not text:
        return []
    return [name for name, pat in _INJECTION_PATTERNS if pat.search(text)]


@dataclass(slots=True)
class _ExtractedPage:
    page_num: int
    cleaned: str
    needs_ocr: bool
    png_bytes: bytes | None = None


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


def _read_page(page: object, page_num: int, capture_pixmap: bool) -> _ExtractedPage:
    """Extract raw text and optional OCR PNG bytes from a single PyMuPDF page."""
    try:
        raw_text = str(page.get_text("text", sort=True) or "")  # type: ignore[attr-defined]
    except Exception as exc:
        raise ExtractionError(
            f"Failed to extract text from PDF page {page_num}: {exc}"
        ) from exc

    has_visuals = bool(page.get_images() or page.get_drawings())  # type: ignore[attr-defined]
    cleaned = _clean_text(raw_text)
    needs_ocr = capture_pixmap and _page_needs_ocr(raw_text, has_visuals)
    png_bytes: bytes | None = None
    if needs_ocr:
        try:
            pixmap = page.get_pixmap(dpi=150)  # type: ignore[attr-defined]
            png_bytes = bytes(pixmap.tobytes("png"))
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "Pixmap render failed on page %d: %s", page_num, type(exc).__name__
            )
            needs_ocr = False
    return _ExtractedPage(
        page_num=page_num,
        cleaned=cleaned,
        needs_ocr=needs_ocr,
        png_bytes=png_bytes,
    )


def _extract_pdf_range(
    data: bytes,
    start_idx: int,
    end_idx: int,
    capture_pixmap: bool,
) -> list[_ExtractedPage]:
    """Open an in-memory PDF stream on a worker thread and extract a page slice."""
    sub_doc = pymupdf.open(stream=data, filetype="pdf")
    try:
        return [
            _read_page(sub_doc[idx], idx + 1, capture_pixmap)
            for idx in range(start_idx, end_idx)
        ]
    finally:
        sub_doc.close()


def _extract_pdf(
    data: bytes,
    vision_extractor: VisionExtractor | None = None,
    max_ocr_pages: int = 12,
    workers: int = _DEFAULT_EXTRACT_WORKERS,
    max_pages: int = _DEFAULT_MAX_PDF_PAGES,
) -> str:
    """Extract layout-ordered text per page in parallel, with bounded OCR pool."""
    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise ExtractionError(
            "PDF file appears corrupt or unreadable. Please upload a valid PDF."
        ) from exc

    try:
        if doc.is_encrypted:
            raise ExtractionError("PDF is password-protected and cannot be read.")

        total_pages = len(doc)
        if total_pages == 0:
            raise ExtractionError(
                "PDF contains no extractable text; it may be scanned or image-only."
            )
        if max_pages > 0 and total_pages > max_pages:
            raise ExtractionError(
                f"PDF has {total_pages} pages, exceeding the {max_pages}-page safety limit."
            )

        pool_size = max(1, workers)
        capture_pixmap = vision_extractor is not None and max_ocr_pages > 0
        extracted_pages: list[_ExtractedPage] = []

        if total_pages > 4 and pool_size > 1:
            batch_workers = min(pool_size, total_pages)
            step = (total_pages + batch_workers - 1) // batch_workers
            ranges = [
                (i, min(i + step, total_pages))
                for i in range(0, total_pages, step)
            ]
            try:
                with ThreadPoolExecutor(max_workers=batch_workers) as pool:
                    futures = [
                        pool.submit(_extract_pdf_range, data, start, end, capture_pixmap)
                        for start, end in ranges
                    ]
                    for future in futures:
                        extracted_pages.extend(future.result())
            except ExtractionError:
                raise
            except Exception:  # noqa: BLE001  # Fallback for single-open mocked docs
                extracted_pages = []

        if not extracted_pages:
            extracted_pages = [
                _read_page(doc[idx], idx + 1, capture_pixmap)
                for idx in range(total_pages)
            ]

        if vision_extractor is not None and max_ocr_pages > 0:
            ocr_targets = [
                entry
                for entry in extracted_pages
                if entry.needs_ocr and entry.png_bytes is not None
            ][:max_ocr_pages]

            if len(ocr_targets) == 1:
                target = ocr_targets[0]
                try:
                    ocr_text = _clean_text(
                        vision_extractor(target.png_bytes or b"", target.page_num)
                    )
                    if ocr_text:
                        target.cleaned = ocr_text
                except QuotaExceededError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        "Vision OCR fallback failed on page %d: %s",
                        target.page_num,
                        type(exc).__name__,
                    )
            elif len(ocr_targets) > 1:
                ocr_workers = min(pool_size, len(ocr_targets))

                def _run_ocr(entry: _ExtractedPage) -> str:
                    assert entry.png_bytes is not None
                    return _clean_text(
                        vision_extractor(entry.png_bytes, entry.page_num)
                    )

                with ThreadPoolExecutor(max_workers=ocr_workers) as ocr_pool:
                    future_map = [
                        (entry, ocr_pool.submit(_run_ocr, entry))
                        for entry in ocr_targets
                    ]
                    for entry, ocr_future in future_map:
                        try:
                            ocr_text = ocr_future.result()
                            if ocr_text:
                                entry.cleaned = ocr_text
                        except QuotaExceededError:
                            raise
                        except Exception as exc:  # noqa: BLE001
                            logger.warning(
                                "Vision OCR fallback failed on page %d: %s",
                                entry.page_num,
                                type(exc).__name__,
                            )

        pages = [
            f"## Page {entry.page_num}\n\n{entry.cleaned}"
            for entry in extracted_pages
            if entry.cleaned
        ]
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


def _iter_docx_body_blocks(
    document: docx.document.Document,
) -> list[Paragraph | Table]:
    """Yield Word paragraphs and tables in exact document body order."""
    blocks: list[Paragraph | Table] = []
    body = document.element.body
    for child in body.iterchildren():
        if isinstance(child, CT_P):
            blocks.append(Paragraph(child, document))
        elif isinstance(child, CT_Tbl):
            blocks.append(Table(child, document))
    return blocks


def _table_to_markdown(table: Table) -> str:
    """Format a python-docx Table as a clean Markdown table block."""
    rows: list[list[str]] = []
    for row in table.rows:
        cells = [_clean_text(cell.text).replace("|", "\\|") for cell in row.cells]
        if any(cells):
            rows.append(cells)
    if not rows:
        return ""
    col_count = max(len(r) for r in rows)
    padded = [r + [""] * (col_count - len(r)) for r in rows]
    lines = ["| " + " | ".join(padded[0]) + " |", "| " + " | ".join(["---"] * col_count) + " |"]
    for row_cells in padded[1:]:
        lines.append("| " + " | ".join(row_cells) + " |")
    return "\n".join(lines)


def _extract_docx(
    data: bytes,
    *,
    max_uncompressed_mb: int = _DEFAULT_MAX_DOCX_UNCOMPRESSED_MB,
) -> str:
    """Extract markdown-formatted text and tables from a DOCX buffer in body order."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            total_uncompressed = sum(info.file_size for info in archive.infolist())
    except (zipfile.BadZipFile, OSError, RuntimeError) as exc:
        raise ExtractionError(
            "DOCX file appears corrupt or is not a valid Office archive."
        ) from exc

    limit_bytes = max(1, max_uncompressed_mb) * 1024 * 1024
    if total_uncompressed > limit_bytes:
        raise ExtractionError(
            f"DOCX uncompressed content exceeds the {max_uncompressed_mb} MB safety limit."
        )

    try:
        document = docx.Document(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError("DOCX file could not be parsed.") from exc

    blocks: list[str] = []
    for item in _iter_docx_body_blocks(document):
        if isinstance(item, Paragraph):
            text = _clean_text(item.text)
            if not text:
                continue
            style_name = item.style.name if item.style is not None else None
            prefix = _heading_prefix(style_name)
            blocks.append(f"{prefix}{text}")
        else:
            md_table = _table_to_markdown(item)
            if md_table:
                blocks.append(md_table)

    if not blocks:
        raise ExtractionError("DOCX file contains no extractable text.")
    return "\n\n".join(blocks)


def convert_docx_to_pdf(
    data: bytes,
    *,
    max_uncompressed_mb: int = _DEFAULT_MAX_DOCX_UNCOMPRESSED_MB,
    max_pages: int = _DEFAULT_MAX_PDF_PAGES,
) -> bytes:
    """Render an uploaded DOCX buffer into clean paginated PDF bytes in memory."""
    import html as html_mod

    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            total_uncompressed = sum(info.file_size for info in archive.infolist())
    except (zipfile.BadZipFile, OSError, RuntimeError) as exc:
        raise ExtractionError(
            "DOCX file appears corrupt or is not a valid Office archive."
        ) from exc

    limit_bytes = max(1, max_uncompressed_mb) * 1024 * 1024
    if total_uncompressed > limit_bytes:
        raise ExtractionError(
            f"DOCX uncompressed content exceeds the {max_uncompressed_mb} MB safety limit."
        )

    try:
        document = docx.Document(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError("DOCX file could not be parsed.") from exc

    html_parts: list[str] = [
        (
            "<html><head><style>"
            "body{font-family:sans-serif;font-size:11pt;line-height:1.5;color:#111827;}"
            "h1{font-size:18pt;margin:14pt 0 6pt;} h2{font-size:14pt;margin:12pt 0 5pt;}"
            "h3,h4,h5,h6{font-size:12pt;margin:10pt 0 4pt;} p{margin:0 0 8pt;}"
            "table{border-collapse:collapse;margin:8pt 0;width:100%;}"
            "td,th{border:1px solid #d1d5db;padding:4pt 6pt;font-size:10pt;}"
            "</style></head><body>"
        )
    ]
    has_content = False
    for item in _iter_docx_body_blocks(document):
        if isinstance(item, Paragraph):
            text = _clean_text(item.text)
            if not text:
                continue
            has_content = True
            escaped = html_mod.escape(text)
            style_name = item.style.name if item.style is not None else None
            prefix = _heading_prefix(style_name)
            if prefix:
                level = min(len(prefix.strip()), 6)
                html_parts.append(f"<h{level}>{escaped}</h{level}>")
            else:
                html_parts.append(f"<p>{escaped}</p>")
        else:
            rows_html: list[str] = []
            for row in item.rows:
                cells_html = "".join(
                    f"<td>{html_mod.escape(_clean_text(cell.text))}</td>" for cell in row.cells
                )
                if cells_html:
                    has_content = True
                    rows_html.append(f"<tr>{cells_html}</tr>")
            if rows_html:
                html_parts.append(f"<table>{''.join(rows_html)}</table>")

    if not has_content:
        raise ExtractionError("DOCX file contains no extractable text.")

    html_parts.append("</body></html>")
    story = pymupdf.Story(html="".join(html_parts))
    page_rect = pymupdf.paper_rect("letter")
    mediabox = pymupdf.Rect(54, 54, page_rect.width - 54, page_rect.height - 54)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    more = True
    page_count = 0
    while more and page_count < max_pages:
        dev = writer.begin_page(page_rect)
        more, _ = story.place(mediabox)
        story.draw(dev, None)
        writer.end_page()
        page_count += 1
    writer.close()
    return buf.getvalue()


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
    workers: int = _DEFAULT_EXTRACT_WORKERS,
    max_pdf_pages: int = _DEFAULT_MAX_PDF_PAGES,
    max_docx_uncompressed_mb: int = _DEFAULT_MAX_DOCX_UNCOMPRESSED_MB,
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
        workers: Maximum worker threads for PDF page extraction and OCR.
        max_pdf_pages: Maximum allowed PDF pages per upload.
        max_docx_uncompressed_mb: Safety cap on decompressed DOCX archive bytes.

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
            data,
            vision_extractor=vision_extractor,
            max_ocr_pages=max_ocr_pages,
            workers=workers,
            max_pages=max_pdf_pages,
        )
    if ext == ".docx":
        return _extract_docx(
            data, max_uncompressed_mb=max_docx_uncompressed_mb
        )
    if ext in {".txt", ".md"}:
        return _extract_plain_text(data)
    raise ExtractionError(
        f"Unsupported file extension '{ext or 'none'}'. "
        "Supported formats: .pdf, .docx, .txt, .md."
    )
