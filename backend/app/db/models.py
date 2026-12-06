"""SQLModel ORM tables stored in local SQLite."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from sqlmodel import Field, SQLModel


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class DocumentStatus(str, Enum):
    """Processing lifecycle states for an uploaded PDF document."""

    PENDING = "pending"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"


class Notebook(SQLModel, table=True):
    """Study workspace grouping uploaded PDFs, chat history, flashcards, and quizzes."""

    __tablename__ = "notebook"

    id: Optional[int] = Field(default=None, primary_key=True)
    owner_id: str = Field(default="default", index=True, max_length=64)
    title: str = Field(index=True, max_length=200)
    description: str = Field(default="", max_length=1000)
    created_at: datetime = Field(default_factory=utc_now)


class Document(SQLModel, table=True):
    """Uploaded PDF metadata and indexing status tied to a Notebook."""

    __tablename__ = "document"

    id: Optional[int] = Field(default=None, primary_key=True)
    notebook_id: int = Field(foreign_key="notebook.id", index=True)
    filename: str = Field(index=True, max_length=255)
    file_path: str = Field(max_length=500)
    page_count: int = Field(default=0, ge=0)
    status: DocumentStatus = Field(default=DocumentStatus.PENDING, max_length=20)
    error_msg: Optional[str] = Field(default=None, max_length=1000)
    created_at: datetime = Field(default_factory=utc_now)


class ChatMessage(SQLModel, table=True):
    """Persisted Q&A chat message with JSON-encoded source citations."""

    __tablename__ = "chatmessage"

    id: Optional[int] = Field(default=None, primary_key=True)
    notebook_id: int = Field(foreign_key="notebook.id", index=True)
    role: str = Field(max_length=32)
    content: str
    citations_json: str = Field(default="[]")
    created_at: datetime = Field(default_factory=utc_now)


class Flashcard(SQLModel, table=True):
    """Spaced-repetition flashcard grounded in an exact document and page number."""

    __tablename__ = "flashcard"

    id: Optional[int] = Field(default=None, primary_key=True)
    notebook_id: int = Field(foreign_key="notebook.id", index=True)
    front: str
    back: str
    doc_name: str = Field(max_length=255)
    page_number: int = Field(ge=1)
    ease_factor: float = Field(default=2.5, ge=1.3)
    interval: int = Field(default=1, ge=0)
    repetitions: int = Field(default=0, ge=0)
    next_review_at: datetime = Field(default_factory=utc_now)


class QuizQuestion(SQLModel, table=True):
    """Multiple-choice quiz item grounded in an exact document and page number."""

    __tablename__ = "quizquestion"

    id: Optional[int] = Field(default=None, primary_key=True)
    notebook_id: int = Field(foreign_key="notebook.id", index=True)
    question: str
    options_json: str = Field(default="[]")
    correct_index: int = Field(ge=0, le=3)
    explanation: str
    doc_name: str = Field(max_length=255)
    page_number: int = Field(ge=1)
