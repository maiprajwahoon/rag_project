"""Session-scoped private storage for uploaded PDF (and converted DOCX->PDF) binaries."""

from __future__ import annotations

import re
import shutil
from pathlib import Path
from uuid import UUID

_DOC_ID_RE = re.compile(r"^[0-9a-f]{16,64}$", re.IGNORECASE)


def _validate_session_id(session_id: str) -> str:
    return str(UUID(session_id))


def _validate_doc_id(doc_id: str) -> str:
    if not _DOC_ID_RE.match(doc_id):
        raise ValueError(f"Invalid doc_id: {doc_id!r}")
    return doc_id.lower()


class SessionFileStore:
    """Stores original uploaded PDF files strictly isolated by session UUID."""

    def __init__(self, root: Path) -> None:
        self._root = root.resolve()

    def _pdf_path(self, session_id: str, doc_id: str) -> Path:
        sid = _validate_session_id(session_id)
        did = _validate_doc_id(doc_id)
        session_dir = (self._root / sid).resolve()
        candidate = (session_dir / f"{did}.pdf").resolve()
        if session_dir.parent != self._root or candidate.parent != session_dir:
            raise ValueError("Resolved path escapes session storage root.")
        return candidate

    def save_pdf(self, session_id: str, doc_id: str, data: bytes) -> Path:
        """Persist raw PDF bytes under the session's private folder."""
        target = self._pdf_path(session_id, doc_id)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return target

    def get_pdf_path(self, session_id: str, doc_id: str) -> Path | None:
        """Return the owner session's PDF file path if it exists, else None."""
        try:
            target = self._pdf_path(session_id, doc_id)
        except ValueError:
            return None
        return target if target.is_file() else None

    def delete_document(self, session_id: str, doc_id: str) -> None:
        """Delete the stored PDF for ``doc_id`` if owned by ``session_id``."""
        try:
            target = self._pdf_path(session_id, doc_id)
        except ValueError:
            return
        if target.is_file():
            target.unlink(missing_ok=True)

    def delete_session(self, session_id: str) -> None:
        """Delete every stored file for ``session_id``."""
        try:
            sid = _validate_session_id(session_id)
        except ValueError:
            return
        session_dir = (self._root / sid).resolve()
        if session_dir.parent == self._root and session_dir.is_dir():
            shutil.rmtree(session_dir, ignore_errors=True)
