"""Notebook Q&A chat history and SSE streaming endpoints."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.api.notebooks import get_owned_notebook
from app.db.models import ChatMessage
from app.db.session import get_engine, get_session
from app.services.llm import OllamaServiceError, stream_grounded_answer
from app.services.retriever import OllamaEmbeddingError, hybrid_search
from app.services.security import QUERY_LIMITER, get_client_key, resolve_workspace_id

router = APIRouter(prefix="/api/notebooks", tags=["chat"])
SessionDep = Annotated[Session, Depends(get_session)]


class CitationOut(BaseModel):
    doc_name: str
    page_number: int
    section_title: str = "General"
    excerpt: str
    score: float = 0.0


class ChatMessageOut(BaseModel):
    id: int
    notebook_id: int
    role: str
    content: str
    citations: list[CitationOut] = Field(default_factory=list)
    created_at: datetime


class ChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    document_ids: list[int] | None = None


def _sse_event(event: str, payload: object) -> str:
    return f"event: {event}\ndata: {json.dumps(payload)}\n\n"


@router.get("/{notebook_id}/messages", response_model=list[ChatMessageOut])
def get_messages(notebook_id: int, request: Request, session: SessionDep) -> list[ChatMessageOut]:
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    rows = session.exec(
        select(ChatMessage)
        .where(ChatMessage.notebook_id == notebook_id)
        .order_by(ChatMessage.created_at.asc())
    ).all()
    results: list[ChatMessageOut] = []
    for row in rows:
        assert row.id is not None
        raw_cits = json.loads(row.citations_json or "[]")
        results.append(
            ChatMessageOut(
                id=row.id,
                notebook_id=row.notebook_id,
                role=row.role,
                content=row.content,
                citations=[CitationOut(**c) for c in raw_cits],
                created_at=row.created_at,
            )
        )
    return results


@router.post("/{notebook_id}/chat")
async def chat_stream(
    notebook_id: int,
    request: Request,
    body: ChatRequest,
    session: SessionDep,
) -> StreamingResponse:
    QUERY_LIMITER.check(get_client_key(request))
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    question = body.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")

    prev_rows = list(
        reversed(
            session.exec(
                select(ChatMessage)
                .where(ChatMessage.notebook_id == notebook_id)
                .order_by(ChatMessage.created_at.desc())
                .limit(6)
            ).all()
        )
    )
    history = [{"role": r.role, "content": r.content} for r in prev_rows]

    user_msg = ChatMessage(
        notebook_id=notebook_id,
        role="user",
        content=question,
        citations_json="[]",
    )
    session.add(user_msg)
    session.commit()

    async def event_stream() -> AsyncIterator[str]:
        yield _sse_event("status", {"stage": "searching", "message": "Searching document passages..."})
        try:
            retrieved = await asyncio.to_thread(
                hybrid_search,
                query=question,
                notebook_id=notebook_id,
                document_ids=body.document_ids,
            )
        except OllamaEmbeddingError as exc:
            yield _sse_event("error", {"detail": str(exc)})
            return

        citations_payload = [
            CitationOut(
                doc_name=c.doc_name,
                page_number=c.page_number,
                section_title=c.section_title,
                excerpt=c.text[:450],
                score=c.score,
            ).model_dump()
            for c in retrieved
        ]

        yield _sse_event("citations", citations_payload)
        yield _sse_event("status", {"stage": "generating", "message": "Generating grounded answer..."})
        collected_tokens: list[str] = []
        try:
            async for token in stream_grounded_answer(
                query=question,
                retrieved_chunks=retrieved,
                chat_history=history,
            ):
                collected_tokens.append(token)
                yield _sse_event("token", {"token": token})
        except OllamaServiceError as exc:
            yield _sse_event("error", {"detail": str(exc)})
            return

        full_answer = "".join(collected_tokens).strip()
        with Session(get_engine()) as save_session:
            assistant_msg = ChatMessage(
                notebook_id=notebook_id,
                role="assistant",
                content=full_answer,
                citations_json=json.dumps(citations_payload),
            )
            save_session.add(assistant_msg)
            save_session.commit()
            save_session.refresh(assistant_msg)
            msg_id = assistant_msg.id

        yield _sse_event("done", {"message_id": msg_id, "citations": citations_payload})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
