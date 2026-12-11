"""Indexing pipeline: load -> chunk -> embed -> upsert into Qdrant."""

from pathlib import Path

from rag_project.indexing.embedder import Embedder
from rag_project.indexing.store import QdrantStore
from rag_project.ingestion.chunker import chunk_documents
from rag_project.ingestion.contextual import ChunkContextCache, build_contextual_texts
from rag_project.ingestion.loader import load_documents

_VECTOR_SIZE = 384


def build_index(
    docs_root: Path,
    docs_src_root: Path | None = None,
    collection_name: str = "fastapi_docs",
    *,
    contextual_prefix: bool = False,
    embedder: Embedder | None = None,
    context_cache_path: Path | None = None,
) -> None:
    """Load, chunk, embed, and upsert all documents under *docs_root*.

    Re-running this function on an already-indexed collection is safe: Qdrant
    upserts are idempotent because point IDs are deterministic UUID5 values
    derived from each chunk's stable ``chunk_id``.

    Args:
        docs_root: Root directory containing the markdown documentation files.
        docs_src_root: Optional path to the ``docs_src`` directory used to
            resolve ``{* ... *}`` include directives during loading.
        collection_name: Qdrant collection to write into (default
            ``"fastapi_docs"``).
        contextual_prefix: When True, prepend document title, heading path, and
            context sentence to text before embedding.
        embedder: Optional preloaded Embedder instance to avoid reloading.
        context_cache_path: Optional cache file for LLM context sentences.
    """
    docs = load_documents(docs_root, docs_src_root=docs_src_root)
    chunks = chunk_documents(docs)

    active_embedder = embedder or Embedder()
    if contextual_prefix:
        cache = ChunkContextCache(context_cache_path) if context_cache_path else None
        texts = build_contextual_texts(chunks, cache=cache)
    else:
        texts = [c.text for c in chunks]
    vectors = active_embedder.embed_documents(texts)

    store = QdrantStore(collection_name=collection_name)
    store.ensure_collection(vector_size=_VECTOR_SIZE)
    store.upsert_chunks(chunks, vectors)

    print(
        f"Indexed {len(docs)} documents, {len(chunks)} chunks "
        f"(contextual={contextual_prefix}) -> collection '{collection_name}'."
    )


def main() -> None:
    """Entry point for ``python -m rag_project.indexing.pipeline``.

    Expects the FastAPI English docs to be present at the conventional path
    ``data/raw/fastapi/docs/en/docs`` relative to the current working directory.
    """
    cwd = Path.cwd()
    docs_root = cwd / "data" / "raw" / "fastapi" / "docs" / "en" / "docs"
    docs_src_root = cwd / "data" / "raw" / "fastapi" / "docs_src"
    build_index(docs_root=docs_root, docs_src_root=docs_src_root)


if __name__ == "__main__":
    main()
