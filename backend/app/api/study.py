"""Summary, Flashcards (with SM-2 spaced repetition & Anki CSV export), and Quiz endpoints."""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.api.notebooks import get_owned_notebook
from app.db.models import Flashcard, QuizQuestion
from app.db.session import get_session
from app.services.llm import (
    OllamaServiceError,
    SummaryResult,
    SummaryStyle,
    generate_flashcards,
    generate_quiz,
    generate_summary,
)
from app.services.retriever import get_notebook_chunks
from app.services.security import QUERY_LIMITER, get_client_key, resolve_workspace_id

router = APIRouter(tags=["study"])
SessionDep = Annotated[Session, Depends(get_session)]


class SummaryRequest(BaseModel):
    style: SummaryStyle = "overview"
    topic: str = Field(default="", max_length=300)
    document_ids: list[int] | None = None
    page_start: int | None = Field(default=None, ge=1)
    page_end: int | None = Field(default=None, ge=1)


class StudyGenerateRequest(BaseModel):
    count: int = Field(default=6, ge=1, le=15)
    document_ids: list[int] | None = None


class FlashcardOut(BaseModel):
    id: int
    notebook_id: int
    front: str
    back: str
    doc_name: str
    page_number: int
    ease_factor: float
    interval: int
    repetitions: int
    next_review_at: datetime


class FlashcardReviewRequest(BaseModel):
    quality: int = Field(ge=0, le=5)


class QuizQuestionOut(BaseModel):
    id: int
    notebook_id: int
    question: str
    options: list[str]
    correct_index: int
    explanation: str
    doc_name: str
    page_number: int


def _to_flashcard_out(card: Flashcard) -> FlashcardOut:
    assert card.id is not None
    return FlashcardOut(
        id=card.id,
        notebook_id=card.notebook_id,
        front=card.front,
        back=card.back,
        doc_name=card.doc_name,
        page_number=card.page_number,
        ease_factor=card.ease_factor,
        interval=card.interval,
        repetitions=card.repetitions,
        next_review_at=card.next_review_at,
    )


def _to_quiz_out(q: QuizQuestion) -> QuizQuestionOut:
    assert q.id is not None
    return QuizQuestionOut(
        id=q.id,
        notebook_id=q.notebook_id,
        question=q.question,
        options=json.loads(q.options_json or "[]"),
        correct_index=q.correct_index,
        explanation=q.explanation,
        doc_name=q.doc_name,
        page_number=q.page_number,
    )


@router.post("/api/notebooks/{notebook_id}/summary", response_model=SummaryResult)
async def create_summary(
    notebook_id: int,
    request: Request,
    body: SummaryRequest,
    session: SessionDep,
) -> SummaryResult:
    QUERY_LIMITER.check(get_client_key(request))
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    chunks = get_notebook_chunks(
        notebook_id=notebook_id,
        document_ids=body.document_ids,
        page_start=body.page_start,
        page_end=body.page_end,
    )
    if not chunks:
        raise HTTPException(
            status_code=400,
            detail="No indexed PDF content found in this notebook for the requested scope.",
        )
    try:
        return await generate_summary(chunks=chunks, style=body.style, topic=body.topic)
    except OllamaServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/api/notebooks/{notebook_id}/flashcards/generate", response_model=list[FlashcardOut])
async def create_flashcards(
    notebook_id: int,
    request: Request,
    body: StudyGenerateRequest,
    session: SessionDep,
) -> list[FlashcardOut]:
    QUERY_LIMITER.check(get_client_key(request))
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    chunks = get_notebook_chunks(notebook_id=notebook_id, document_ids=body.document_ids)
    if not chunks:
        raise HTTPException(status_code=400, detail="No indexed PDF content found in this notebook.")

    try:
        generated = await generate_flashcards(chunks=chunks, count=body.count)
    except OllamaServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    saved: list[FlashcardOut] = []
    for item in generated:
        card = Flashcard(
            notebook_id=notebook_id,
            front=item.front,
            back=item.back,
            doc_name=item.doc_name,
            page_number=item.page_number,
        )
        session.add(card)
        session.commit()
        session.refresh(card)
        saved.append(_to_flashcard_out(card))
    return saved


@router.get("/api/notebooks/{notebook_id}/flashcards", response_model=list[FlashcardOut])
def list_flashcards(notebook_id: int, request: Request, session: SessionDep) -> list[FlashcardOut]:
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))
    cards = session.exec(select(Flashcard).where(Flashcard.notebook_id == notebook_id)).all()
    return [_to_flashcard_out(c) for c in cards]


@router.post("/api/flashcards/{card_id}/review", response_model=FlashcardOut)
def review_flashcard(
    card_id: int,
    request: Request,
    body: FlashcardReviewRequest,
    session: SessionDep,
) -> FlashcardOut:
    """Update SM-2 spaced repetition interval, repetitions, ease_factor, and next_review_at."""
    card = session.get(Flashcard, card_id)
    if card is None:
        raise HTTPException(status_code=404, detail="Flashcard not found.")
    get_owned_notebook(session, card.notebook_id, resolve_workspace_id(request))

    q = body.quality
    if q < 3:
        card.repetitions = 0
        card.interval = 1
    else:
        if card.repetitions == 0:
            card.interval = 1
        elif card.repetitions == 1:
            card.interval = 6
        else:
            card.interval = max(1, round(card.interval * card.ease_factor))
        card.repetitions += 1

    new_ef = card.ease_factor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))
    card.ease_factor = round(max(1.3, new_ef), 4)
    card.next_review_at = datetime.now(timezone.utc) + timedelta(days=card.interval)

    session.add(card)
    session.commit()
    session.refresh(card)
    return _to_flashcard_out(card)


@router.get("/api/notebooks/{notebook_id}/flashcards/export")
def export_flashcards_csv(
    notebook_id: int,
    request: Request,
    session: SessionDep,
    workspace_id: str | None = None,
) -> StreamingResponse:
    """Export notebook flashcards as an Anki-compatible CSV with source citations."""
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request, workspace_id))

    cards = session.exec(select(Flashcard).where(Flashcard.notebook_id == notebook_id)).all()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["front", "back", "tags"])
    for c in cards:
        back_with_citation = f"{c.back} [{c.doc_name} · p.{c.page_number}]"
        safe_tag = f"{c.doc_name.replace(' ', '_')}_p{c.page_number}"
        writer.writerow([c.front, back_with_citation, safe_tag])

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="notebook_{notebook_id}_flashcards.csv"'},
    )


@router.post("/api/notebooks/{notebook_id}/quiz/generate", response_model=list[QuizQuestionOut])
async def create_quiz(
    notebook_id: int,
    request: Request,
    body: StudyGenerateRequest,
    session: SessionDep,
) -> list[QuizQuestionOut]:
    QUERY_LIMITER.check(get_client_key(request))
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    chunks = get_notebook_chunks(notebook_id=notebook_id, document_ids=body.document_ids)
    if not chunks:
        raise HTTPException(status_code=400, detail="No indexed PDF content found in this notebook.")

    try:
        generated = await generate_quiz(chunks=chunks, count=body.count)
    except OllamaServiceError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    saved: list[QuizQuestionOut] = []
    for item in generated:
        row = QuizQuestion(
            notebook_id=notebook_id,
            question=item.question,
            options_json=json.dumps(item.options),
            correct_index=item.correct_index,
            explanation=item.explanation,
            doc_name=item.doc_name,
            page_number=item.page_number,
        )
        session.add(row)
        session.commit()
        session.refresh(row)
        saved.append(_to_quiz_out(row))
    return saved


@router.get("/api/notebooks/{notebook_id}/quiz", response_model=list[QuizQuestionOut])
def list_quiz(notebook_id: int, request: Request, session: SessionDep) -> list[QuizQuestionOut]:
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))
    rows = session.exec(select(QuizQuestion).where(QuizQuestion.notebook_id == notebook_id)).all()
    return [_to_quiz_out(r) for r in rows]
