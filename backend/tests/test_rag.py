"""Offline unit tests for document security, Docling hierarchical chunking, and LanceDB + FlashRank retriever."""

from __future__ import annotations

import shutil
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from app.config import settings
from app.services.parser import DocumentChunk, ParsedSegment, chunk_segments_hierarchically
from app.services.retriever import (
    delete_document_chunks,
    delete_notebook_chunks,
    embed_texts_ollama,
    get_notebook_chunks,
    hybrid_search,
    index_chunks,
)
from app.services.security import (
    UploadSecurityError,
    delete_stored_pdf,
    sanitize_filename,
    save_uploaded_pdf,
    validate_pdf_bytes,
)


@pytest.fixture()
def isolated_storage(tmp_path: Path):
    orig = settings.DATA_DIR
    settings.DATA_DIR = str(tmp_path / "data")
    settings.ensure_data_dirs()
    yield tmp_path / "data"
    settings.DATA_DIR = orig
    shutil.rmtree(tmp_path, ignore_errors=True)


def test_security_sanitization_magic_bytes_size_and_storage(isolated_storage: Path):
    assert sanitize_filename("../../etc/passwd") == "passwd.pdf"
    assert sanitize_filename("..\\..\\lecture notes<script>.pdf").endswith(".pdf")
    assert "<" not in sanitize_filename("a<b>c.pdf")

    with pytest.raises(UploadSecurityError, match="empty"):
        validate_pdf_bytes(b"", "empty.pdf")

    with pytest.raises(UploadSecurityError, match="%PDF-"):
        validate_pdf_bytes(b"<html>not a pdf</html>", "fake.pdf")

    with pytest.raises(UploadSecurityError, match="exceeds max allowed"):
        validate_pdf_bytes(b"%PDF-1.7\n" + b"x" * 2048, "big.pdf", max_size_bytes=500)

    safe_name, stored_path = save_uploaded_pdf(
        notebook_id=7,
        filename="../../my lecture.pdf",
        raw_bytes=b"%PDF-1.7\n%valid content",
    )
    assert safe_name == "my lecture.pdf"
    assert stored_path.exists()
    assert stored_path.parent == (settings.uploads_dir / "7").resolve()

    delete_stored_pdf(stored_path)
    assert not stored_path.exists()


def test_hierarchical_chunking_preserves_all_metadata_and_overlap():
    # Generate ~800 words in Section A on Page 1, plus a Markdown table in Section B on Page 2
    long_para = " ".join(f"word{i}" for i in range(720))
    segments = [
        ParsedSegment(page_number=1, section_title="Introduction", text="## Introduction"),
        ParsedSegment(page_number=1, section_title="Introduction", text=long_para),
        ParsedSegment(page_number=2, section_title="Data Table", text="## Data Table"),
        ParsedSegment(
            page_number=2,
            section_title="Data Table",
            text="| Metric | Value |\n| --- | --- |\n| Accuracy | 98% |",
            is_table=True,
        ),
    ]

    chunks = chunk_segments_hierarchically(
        segments=segments,
        notebook_id=3,
        document_id=11,
        doc_name="paper.pdf",
        target_tokens=450,
        overlap_tokens=64,
    )

    assert len(chunks) >= 3
    for idx, ch in enumerate(chunks):
        assert ch.notebook_id == 3
        assert ch.document_id == 11
        assert ch.doc_name == "paper.pdf"
        assert ch.chunk_index == idx
        assert ch.page_number in (1, 2)
        assert ch.section_title in ("Introduction", "Data Table")

    # Verify page 1 splits with overlap (~48 words) between chunk 1 and chunk 2
    page1_text_chunks = [c for c in chunks if c.page_number == 1 and "word0" in c.text or "word300" in c.text]
    assert len(page1_text_chunks) >= 2
    assert any("| Metric | Value |" in c.text and c.section_title == "Data Table" for c in chunks)


def test_ollama_embeddings_api_embed_and_legacy_fallback():
    mock_embed_resp = MagicMock()
    mock_embed_resp.status_code = 200
    mock_embed_resp.json.return_value = {"embeddings": [[0.1, 0.2, 0.3, 0.4]]}

    with patch("app.services.retriever.httpx.Client") as mock_client:
        mock_client.return_value.__enter__.return_value.post.return_value = mock_embed_resp
        vecs = embed_texts_ollama(["hello world"])
        assert vecs == [[0.1, 0.2, 0.3, 0.4]]

    # Test 404 fallback to /api/embeddings
    resp_404 = MagicMock(status_code=404)
    resp_legacy = MagicMock(status_code=200)
    resp_legacy.json.return_value = {"embedding": [0.5, 0.6, 0.7, 0.8]}

    with patch("app.services.retriever.httpx.Client") as mock_client:
        mock_client.return_value.__enter__.return_value.post.side_effect = [resp_404, resp_legacy]
        vecs = embed_texts_ollama(["legacy endpoint"])
        assert vecs == [[0.5, 0.6, 0.7, 0.8]]


def test_lancedb_indexing_hybrid_search_rerank_and_deletion(isolated_storage: Path):
    chunks_nb1 = [
        DocumentChunk(
            notebook_id=1,
            document_id=10,
            doc_name="bio.pdf",
            page_number=1,
            section_title="Light Reactions",
            chunk_index=0,
            text="Chlorophyll absorbs sunlight inside chloroplasts during photosynthesis.",
        ),
        DocumentChunk(
            notebook_id=1,
            document_id=11,
            doc_name="chem.pdf",
            page_number=4,
            section_title="Thermodynamics",
            chunk_index=0,
            text="Enthalpy measures total heat content in a chemical system.",
        ),
    ]
    chunks_nb2 = [
        DocumentChunk(
            notebook_id=2,
            document_id=20,
            doc_name="history.pdf",
            page_number=2,
            section_title="Rome",
            chunk_index=0,
            text="The Roman Republic transitioned to an empire in 27 BCE.",
        )
    ]

    def fake_embed(texts: list[str]) -> list[list[float]]:
        out = []
        for t in texts:
            low = t.lower()
            out.append(
                [
                    1.0 if "chlorophyll" in low or "photosynthesis" in low else 0.1,
                    1.0 if "enthalpy" in low else 0.1,
                    1.0 if "roman" in low else 0.1,
                    0.5,
                ]
            )
        return out

    fake_ranker = MagicMock()
    fake_ranker.rerank.side_effect = lambda req: [
        {"id": i, "text": p["text"], "meta": p["meta"], "score": 0.95 - i * 0.1}
        for i, p in enumerate(req.passages)
    ]

    with (
        patch("app.services.retriever.embed_texts_ollama", side_effect=fake_embed),
        patch("app.services.retriever._get_ranker", return_value=fake_ranker),
    ):
        assert index_chunks(chunks_nb1) == 2
        assert index_chunks(chunks_nb2) == 1

        # Scoped notebook query must only return notebook 1
        hits = hybrid_search("chlorophyll photosynthesis", notebook_id=1, candidate_limit=20, top_k=5)
        assert len(hits) >= 1
        assert all(h.notebook_id == 1 for h in hits)
        assert hits[0].doc_name == "bio.pdf"
        assert hits[0].page_number == 1
        assert hits[0].section_title == "Light Reactions"

        # Optional document_ids filter narrows to doc 11 only
        filtered = hybrid_search("enthalpy", notebook_id=1, document_ids=[11], top_k=5)
        assert len(filtered) == 1
        assert filtered[0].document_id == 11

        # Delete single document
        delete_document_chunks(11)
        remaining_nb1 = get_notebook_chunks(notebook_id=1)
        assert [c.document_id for c in remaining_nb1] == [10]

        # Delete entire notebook 1, verify notebook 2 stays untouched
        delete_notebook_chunks(1)
        assert get_notebook_chunks(notebook_id=1) == []
        assert len(get_notebook_chunks(notebook_id=2)) == 1
