"""Persistent LanceDB hybrid search (Vector + BM25 FTS), Ollama embeddings, and FlashRank reranking."""

from __future__ import annotations

import os
import threading
from typing import Any

import httpx
import lancedb
from flashrank import Ranker, RerankRequest
from pydantic import BaseModel

from app.config import settings
from app.services.parser import DocumentChunk

_TABLE_NAME = "notebook_chunks"
_LANCE_LOCK = threading.Lock()
_RANKER_LOCK = threading.Lock()
_RANKER: Ranker | None = None


def warmup_retriever() -> None:
    """Pre-load FlashRank ONNX reranker and warm local Ollama model memory at startup."""
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return
    try:
        _get_ranker()
    except Exception:
        pass
    try:
        base_url = settings.ollama_request_base_url
        with httpx.Client(timeout=2.0) as client:
            client.post(
                f"{base_url}/api/chat",
                json={
                    "model": settings.CHAT_MODEL,
                    "messages": [],
                    "keep_alive": settings.OLLAMA_KEEP_ALIVE,
                },
            )
    except Exception:
        pass


class OllamaEmbeddingError(RuntimeError):
    """Raised when local Ollama cannot generate embeddings."""


class RetrievedChunk(BaseModel):
    """Retrieved & reranked chunk preserving full source provenance."""

    notebook_id: int
    document_id: int
    doc_name: str
    page_number: int
    section_title: str
    chunk_index: int
    text: str
    score: float = 0.0


def _get_ranker() -> Ranker:
    global _RANKER
    with _RANKER_LOCK:
        if _RANKER is None:
            settings.ensure_data_dirs()
            _RANKER = Ranker(
                model_name=settings.FLASHRANK_MODEL,
                cache_dir=str(settings.flashrank_cache_dir),
            )
        return _RANKER


def _get_db() -> lancedb.DBConnection:
    settings.ensure_data_dirs()
    return lancedb.connect(str(settings.lancedb_dir))


def _open_table_if_exists() -> Any | None:
    db = _get_db()
    if _TABLE_NAME not in db.table_names():
        return None
    return db.open_table(_TABLE_NAME)


def embed_texts_ollama(texts: list[str], batch_size: int = 64) -> list[list[float]]:
    """Generate embeddings via local Ollama (`nomic-embed-text`) using /api/embed or /api/embeddings."""
    if not texts:
        return []

    base_url = settings.ollama_request_base_url
    vectors: list[list[float]] = []

    try:
        with httpx.Client(timeout=settings.OLLAMA_TIMEOUT_SECONDS) as client:
            for start in range(0, len(texts), batch_size):
                batch = texts[start : start + batch_size]
                resp = client.post(
                    f"{base_url}/api/embed",
                    json={
                        "model": settings.EMBED_MODEL,
                        "input": batch,
                        "keep_alive": settings.OLLAMA_KEEP_ALIVE,
                    },
                )
                if resp.status_code == 404:
                    # Fallback for older Ollama versions exposing /api/embeddings
                    for item in batch:
                        single = client.post(
                            f"{base_url}/api/embeddings",
                            json={"model": settings.EMBED_MODEL, "prompt": item},
                        )
                        if single.status_code >= 400:
                            raise OllamaEmbeddingError(
                                f"Ollama embedding error ({single.status_code}): ensure `{settings.EMBED_MODEL}` is pulled."
                            )
                        vectors.append([float(x) for x in single.json()["embedding"]])
                    continue

                if resp.status_code >= 400:
                    raise OllamaEmbeddingError(
                        f"Ollama embedding error ({resp.status_code}): ensure `{settings.EMBED_MODEL}` is pulled."
                    )
                batch_vecs = resp.json().get("embeddings", [])
                if len(batch_vecs) != len(batch):
                    raise OllamaEmbeddingError("Ollama returned unexpected number of embeddings.")
                vectors.extend([[float(x) for x in vec] for vec in batch_vecs])
    except httpx.HTTPError as exc:
        raise OllamaEmbeddingError(
            f"Cannot reach local Ollama at {base_url}. Start Ollama and pull `{settings.EMBED_MODEL}`."
        ) from exc

    return vectors


def index_chunks(chunks: list[DocumentChunk]) -> int:
    """Embed chunks via local Ollama and persist into LanceDB with BM25 FTS index."""
    if not chunks:
        return 0

    vectors = embed_texts_ollama([c.text for c in chunks])
    rows = [
        {
            "chunk_uid": f"{c.notebook_id}_{c.document_id}_{c.chunk_index}",
            "notebook_id": int(c.notebook_id),
            "document_id": int(c.document_id),
            "doc_name": c.doc_name,
            "page_number": int(c.page_number),
            "section_title": c.section_title,
            "chunk_index": int(c.chunk_index),
            "text": c.text,
            "vector": vec,
        }
        for c, vec in zip(chunks, vectors)
    ]

    doc_ids = sorted({int(c.document_id) for c in chunks})
    with _LANCE_LOCK:
        db = _get_db()
        if _TABLE_NAME in db.table_names():
            table = db.open_table(_TABLE_NAME)
            for did in doc_ids:
                table.delete(f"document_id = {did}")
            table.add(rows)
        else:
            table = db.create_table(_TABLE_NAME, data=rows)

        table.create_fts_index("text", replace=True)

    return len(rows)


def delete_document_chunks(document_id: int) -> None:
    """Delete all LanceDB chunks belonging to a document."""
    with _LANCE_LOCK:
        table = _open_table_if_exists()
        if table is not None:
            table.delete(f"document_id = {int(document_id)}")


def delete_notebook_chunks(notebook_id: int) -> None:
    """Delete all LanceDB chunks belonging to a notebook."""
    with _LANCE_LOCK:
        table = _open_table_if_exists()
        if table is not None:
            table.delete(f"notebook_id = {int(notebook_id)}")


def _build_where_filter(notebook_id: int, document_ids: list[int] | None = None) -> str:
    clauses = [f"notebook_id = {int(notebook_id)}"]
    if document_ids:
        safe_ids = ", ".join(str(int(d)) for d in document_ids)
        clauses.append(f"document_id IN ({safe_ids})")
    return " AND ".join(clauses)


def get_notebook_chunks(
    notebook_id: int,
    document_ids: list[int] | None = None,
    page_start: int | None = None,
    page_end: int | None = None,
) -> list[RetrievedChunk]:
    """Fetch ordered chunks from LanceDB for summarization, flashcards, or quiz generation."""
    table = _open_table_if_exists()
    if table is None:
        return []

    clauses = [_build_where_filter(notebook_id, document_ids)]
    if page_start is not None:
        clauses.append(f"page_number >= {int(page_start)}")
    if page_end is not None:
        clauses.append(f"page_number <= {int(page_end)}")

    where_sql = " AND ".join(clauses)
    rows = table.search().where(where_sql).to_arrow().to_pylist()
    rows.sort(key=lambda r: (int(r["document_id"]), int(r["page_number"]), int(r["chunk_index"])))

    return [
        RetrievedChunk(
            notebook_id=int(r["notebook_id"]),
            document_id=int(r["document_id"]),
            doc_name=str(r["doc_name"]),
            page_number=int(r["page_number"]),
            section_title=str(r.get("section_title", "General")),
            chunk_index=int(r["chunk_index"]),
            text=str(r["text"]),
            score=1.0,
        )
        for r in rows
    ]


def hybrid_search(
    query: str,
    notebook_id: int,
    document_ids: list[int] | None = None,
    candidate_limit: int = settings.RETRIEVAL_CANDIDATES,
    top_k: int = settings.RERANK_TOP_K,
) -> list[RetrievedChunk]:
    """Execute LanceDB Hybrid Search (Vector + BM25 FTS) then FlashRank rerank to top-k."""
    clean_query = query.strip()
    if not clean_query:
        return []

    table = _open_table_if_exists()
    if table is None:
        return []

    query_vecs = embed_texts_ollama([clean_query])
    if not query_vecs:
        return []

    where_sql = _build_where_filter(notebook_id, document_ids)
    limit = max(1, int(candidate_limit))

    try:
        candidates = (
            table.search(query_type="hybrid")
            .vector(query_vecs[0])
            .text(clean_query)
            .where(where_sql)
            .limit(limit)
            .to_list()
        )
    except Exception:
        # Fallback to vector search if FTS index has not been created on an empty/legacy table
        candidates = (
            table.search(query_vecs[0])
            .where(where_sql)
            .limit(limit)
            .to_list()
        )

    if not candidates:
        return []

    passages = [
        {
            "id": idx,
            "text": str(row["text"]),
            "meta": {
                "notebook_id": int(row["notebook_id"]),
                "document_id": int(row["document_id"]),
                "doc_name": str(row["doc_name"]),
                "page_number": int(row["page_number"]),
                "section_title": str(row.get("section_title", "General")),
                "chunk_index": int(row["chunk_index"]),
            },
        }
        for idx, row in enumerate(candidates)
    ]

    ranker = _get_ranker()
    reranked = ranker.rerank(RerankRequest(query=clean_query, passages=passages))
    selected = reranked[: max(1, int(top_k))]

    results: list[RetrievedChunk] = []
    for item in selected:
        meta = item.get("meta", {})
        results.append(
            RetrievedChunk(
                notebook_id=int(meta["notebook_id"]),
                document_id=int(meta["document_id"]),
                doc_name=str(meta["doc_name"]),
                page_number=max(1, int(meta["page_number"])),
                section_title=str(meta.get("section_title", "General")),
                chunk_index=int(meta["chunk_index"]),
                text=str(item["text"]),
                score=round(float(item.get("score", 0.0)), 4),
            )
        )
    return results
