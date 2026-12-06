"""End-to-end FastAPI tests for notebooks, PDF upload/streaming, SSE chat, summary, flashcards, and quiz."""

from __future__ import annotations

import csv
import io
import shutil
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.db.session import reset_engine
from app.main import app
from app.services.llm import (
    GeneratedFlashcard,
    GeneratedQuizQuestion,
    SummaryPoint,
    SummaryResult,
)
from app.services.parser import DocumentChunk
from app.services.retriever import RetrievedChunk


@pytest.fixture()
def client(tmp_path: Path):
    orig = settings.DATA_DIR
    settings.DATA_DIR = str(tmp_path / "data")
    settings.ensure_data_dirs()
    reset_engine()

    with TestClient(app) as c:
        yield c

    reset_engine()
    settings.DATA_DIR = orig
    shutil.rmtree(tmp_path, ignore_errors=True)


def test_notebooks_documents_upload_stream_and_delete(client: TestClient):
    # Create notebook
    nb_resp = client.post(
        "/api/notebooks",
        json={"title": "Biology Notes", "description": "Cell respiration and photosynthesis"},
    )
    assert nb_resp.status_code == 201
    nb_id = nb_resp.json()["id"]

    assert len(client.get("/api/notebooks").json()) == 1

    # Invalid PDF upload returns 400
    bad_resp = client.post(
        f"/api/notebooks/{nb_id}/documents",
        files=[("files", ("not_pdf.pdf", b"plain text", "application/pdf"))],
    )
    assert bad_resp.status_code == 400

    mock_chunks = [
        DocumentChunk(
            notebook_id=nb_id,
            document_id=1,
            doc_name="bio.pdf",
            page_number=1,
            section_title="Overview",
            chunk_index=0,
            text="Photosynthesis uses chlorophyll inside chloroplasts.",
        )
    ]

    with (
        patch("app.api.notebooks.parse_pdf_document", return_value=(mock_chunks, 3)),
        patch("app.api.notebooks.index_chunks", return_value=1),
    ):
        up_resp = client.post(
            f"/api/notebooks/{nb_id}/documents",
            files=[("files", ("../../bio.pdf", b"%PDF-1.7\n%mock pdf bytes", "application/pdf"))],
        )
        assert up_resp.status_code == 202
        doc_id = up_resp.json()[0]["id"]

    docs_resp = client.get(f"/api/notebooks/{nb_id}/documents")
    assert docs_resp.status_code == 200
    assert docs_resp.json()[0]["status"] == "ready"
    assert docs_resp.json()[0]["page_count"] == 3

    # Raw PDF streaming for react-pdf
    pdf_resp = client.get(f"/api/notebooks/{nb_id}/documents/{doc_id}/file")
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"] == "application/pdf"
    assert pdf_resp.content.startswith(b"%PDF-1.7")

    # Delete notebook cleans up DB + LanceDB + uploaded files
    with patch("app.api.notebooks.delete_notebook_chunks") as mock_del_chunks:
        del_resp = client.delete(f"/api/notebooks/{nb_id}")
        assert del_resp.status_code == 200
        mock_del_chunks.assert_called_once_with(nb_id)
    assert client.get("/api/notebooks").json() == []


def test_chat_sse_stream_summary_flashcards_review_export_and_quiz(client: TestClient):
    nb_id = client.post("/api/notebooks", json={"title": "Physics"}).json()["id"]

    sample_retrieved = [
        RetrievedChunk(
            notebook_id=nb_id,
            document_id=1,
            doc_name="physics.pdf",
            page_number=2,
            section_title="Newton's Laws",
            chunk_index=0,
            text="Force equals mass times acceleration (F = ma).",
            score=0.92,
        )
    ]

    async def fake_stream(*_args, **_kwargs):
        yield "Force equals "
        yield "mass times acceleration [physics.pdf · p.2]."

    with (
        patch("app.api.chat.hybrid_search", return_value=sample_retrieved),
        patch("app.api.chat.stream_grounded_answer", side_effect=fake_stream),
    ):
        chat_resp = client.post(
            f"/api/notebooks/{nb_id}/chat",
            json={"question": "What is Newton's second law?"},
        )
        assert chat_resp.status_code == 200
        assert "text/event-stream" in chat_resp.headers["content-type"]
        body = chat_resp.text
        assert "event: citations" in body
        assert "event: token" in body
        assert "event: done" in body
        assert "physics.pdf" in body

    msgs = client.get(f"/api/notebooks/{nb_id}/messages").json()
    assert len(msgs) == 2
    assert msgs[0]["role"] == "user"
    assert msgs[1]["role"] == "assistant"
    assert msgs[1]["citations"][0]["page_number"] == 2

    # Summary (including concept_map Mermaid)
    mock_summary = SummaryResult(
        style="concept_map",
        overview="Covers Newton's second law.",
        points=[SummaryPoint(point="F = ma.", doc_name="physics.pdf", page_number=2)],
        key_topics=["Force", "Acceleration"],
        mermaid_diagram='flowchart TD\n  A["Force"] --> B["F = ma"]',
    )
    with (
        patch("app.api.study.get_notebook_chunks", return_value=sample_retrieved),
        patch("app.api.study.generate_summary", new=AsyncMock(return_value=mock_summary)),
    ):
        sum_resp = client.post(
            f"/api/notebooks/{nb_id}/summary",
            json={"style": "concept_map", "topic": "Newton"},
        )
        assert sum_resp.status_code == 200
        assert sum_resp.json()["mermaid_diagram"].startswith("flowchart TD")
        assert sum_resp.json()["points"][0]["doc_name"] == "physics.pdf"

    # Flashcards generate, list, SM-2 review, and Anki CSV export
    mock_cards = [
        GeneratedFlashcard(
            front="What is Newton's second law?",
            back="F = ma",
            doc_name="physics.pdf",
            page_number=2,
        )
    ]
    with (
        patch("app.api.study.get_notebook_chunks", return_value=sample_retrieved),
        patch("app.api.study.generate_flashcards", new=AsyncMock(return_value=mock_cards)),
    ):
        gen_fc = client.post(f"/api/notebooks/{nb_id}/flashcards/generate", json={"count": 3})
        assert gen_fc.status_code == 200
        card_id = gen_fc.json()[0]["id"]

    assert len(client.get(f"/api/notebooks/{nb_id}/flashcards").json()) == 1

    rev1 = client.post(f"/api/flashcards/{card_id}/review", json={"quality": 5})
    assert rev1.status_code == 200
    assert rev1.json()["repetitions"] == 1
    assert rev1.json()["interval"] == 1

    rev2 = client.post(f"/api/flashcards/{card_id}/review", json={"quality": 4})
    assert rev2.status_code == 200
    assert rev2.json()["repetitions"] == 2
    assert rev2.json()["interval"] == 6

    csv_resp = client.get(f"/api/notebooks/{nb_id}/flashcards/export")
    assert csv_resp.status_code == 200
    assert "text/csv" in csv_resp.headers["content-type"]
    rows = list(csv.reader(io.StringIO(csv_resp.text)))
    assert rows[0] == ["front", "back", "tags"]
    assert "physics.pdf · p.2" in rows[1][1]

    # Quiz generate & list
    mock_quiz = [
        GeneratedQuizQuestion(
            question="Which formula represents Newton's second law?",
            options=["F = ma", "E = mc^2", "V = IR", "PV = nRT"],
            correct_index=0,
            explanation="Force is the product of mass and acceleration.",
            doc_name="physics.pdf",
            page_number=2,
        )
    ]
    with (
        patch("app.api.study.get_notebook_chunks", return_value=sample_retrieved),
        patch("app.api.study.generate_quiz", new=AsyncMock(return_value=mock_quiz)),
    ):
        qz_resp = client.post(f"/api/notebooks/{nb_id}/quiz/generate", json={"count": 3})
        assert qz_resp.status_code == 200
        assert qz_resp.json()[0]["doc_name"] == "physics.pdf"
        assert qz_resp.json()[0]["page_number"] == 2

    assert len(client.get(f"/api/notebooks/{nb_id}/quiz").json()) == 1


def test_multi_user_workspace_isolation(client: TestClient):
    user_a = {"X-Workspace-Id": "user-alpha-1234"}
    user_b = {"X-Workspace-Id": "user-bravo-5678"}

    nb_a = client.post("/api/notebooks", json={"title": "Alpha Private"}, headers=user_a).json()
    nb_b = client.post("/api/notebooks", json={"title": "Bravo Private"}, headers=user_b).json()

    list_a = client.get("/api/notebooks", headers=user_a).json()
    list_b = client.get("/api/notebooks", headers=user_b).json()
    assert [n["title"] for n in list_a] == ["Alpha Private"]
    assert [n["title"] for n in list_b] == ["Bravo Private"]

    # User B cannot read, delete, or query User A's notebook
    assert client.get(f"/api/notebooks/{nb_a['id']}", headers=user_b).status_code == 404
    assert client.delete(f"/api/notebooks/{nb_a['id']}", headers=user_b).status_code == 404
    assert client.get(f"/api/notebooks/{nb_a['id']}/documents", headers=user_b).status_code == 404
    assert client.get(f"/api/notebooks/{nb_a['id']}/messages", headers=user_b).status_code == 404
    assert nb_b["id"] != nb_a["id"]
