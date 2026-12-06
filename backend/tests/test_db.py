"""Unit tests verifying SQLite table creation, ORM models, settings defaults, and /health."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlmodel import Session, select

from app.config import Settings, settings
from app.db.models import ChatMessage, Document, DocumentStatus, Flashcard, Notebook, QuizQuestion
from app.db.session import get_engine, init_db, reset_engine
from app.main import app


@pytest.fixture()
def isolated_data_dir(tmp_path: Path):
    """Isolate DATA_DIR and SQLite engine inside a temporary path per test."""
    orig_data_dir = settings.DATA_DIR
    settings.DATA_DIR = str(tmp_path / "data")
    reset_engine()

    yield tmp_path / "data"

    reset_engine()
    settings.DATA_DIR = orig_data_dir
    shutil.rmtree(tmp_path, ignore_errors=True)


def test_settings_defaults():
    fresh = Settings()
    assert fresh.OLLAMA_BASE_URL == "http://localhost:11434"
    assert fresh.CHAT_MODEL == "llama3.1:8b"
    assert fresh.EMBED_MODEL == "nomic-embed-text"
    assert fresh.OLLAMA_NUM_CTX == 16384
    assert fresh.DATA_DIR == "../data"


def test_sqlite_tables_created_and_crud(isolated_data_dir: Path):
    settings.ensure_data_dirs()
    init_db()

    assert settings.sqlite_path.exists()
    assert settings.lancedb_dir.exists()
    assert settings.uploads_dir.exists()

    table_names = set(inspect(get_engine()).get_table_names())
    assert {"notebook", "document", "chatmessage", "flashcard", "quizquestion"}.issubset(table_names)

    with Session(get_engine()) as session:
        nb = Notebook(title="Biology 101", description="Photosynthesis & cell energy")
        session.add(nb)
        session.commit()
        session.refresh(nb)
        assert nb.id is not None

        doc = Document(
            notebook_id=nb.id,
            filename="biology.pdf",
            file_path=str(settings.uploads_dir / "biology.pdf"),
            page_count=12,
            status=DocumentStatus.READY,
        )
        msg = ChatMessage(
            notebook_id=nb.id,
            role="assistant",
            content="Chlorophyll absorbs sunlight.",
            citations_json=json.dumps([{"doc_name": "biology.pdf", "page_number": 3}]),
        )
        card = Flashcard(
            notebook_id=nb.id,
            front="What is chlorophyll?",
            back="A green pigment that captures light energy.",
            doc_name="biology.pdf",
            page_number=3,
        )
        quiz = QuizQuestion(
            notebook_id=nb.id,
            question="Where do light reactions occur?",
            options_json=json.dumps(["Thylakoid", "Nucleus", "Ribosome", "Golgi"]),
            correct_index=0,
            explanation="Light reactions take place in the thylakoid membrane.",
            doc_name="biology.pdf",
            page_number=4,
        )
        session.add_all([doc, msg, card, quiz])
        session.commit()

        saved_docs = session.exec(select(Document).where(Document.notebook_id == nb.id)).all()
        assert len(saved_docs) == 1
        assert saved_docs[0].status == DocumentStatus.READY


def test_health_endpoint_reachable_and_unreachable(isolated_data_dir: Path):
    with TestClient(app) as client:
        assert settings.sqlite_path.exists()

        # Case 1: Ollama reachable with both models present
        mock_ok_resp = MagicMock()
        mock_ok_resp.json.return_value = {
            "models": [{"name": "nomic-embed-text:latest"}, {"name": "llama3.1:8b"}]
        }
        mock_ok_resp.raise_for_status.return_value = None

        with patch("app.api.health.httpx.Client") as mock_client_cls:
            mock_client_cls.return_value.__enter__.return_value.get.return_value = mock_ok_resp
            resp = client.get("/health", headers={"Origin": "http://localhost:3000"})
            assert resp.status_code == 200
            assert resp.headers.get("access-control-allow-origin") == "http://localhost:3000"
            body = resp.json()
            assert body["status"] == "ok"
            assert body["ollama_reachable"] is True
            assert body["chat_model_ready"] is True
            assert body["embed_model_ready"] is True

        # Case 2: Ollama unreachable
        with patch("app.api.health.httpx.Client") as mock_client_cls:
            mock_client_cls.return_value.__enter__.return_value.get.side_effect = httpx.ConnectError(
                "Connection refused"
            )
            resp = client.get("/health")
            assert resp.status_code == 200
            body = resp.json()
            assert body["status"] == "degraded"
            assert body["ollama_reachable"] is False
