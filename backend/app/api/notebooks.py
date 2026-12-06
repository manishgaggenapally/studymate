"""Notebook and PDF Document CRUD, workspace isolation, background Docling/LanceDB indexing, and PDF file streaming."""

from __future__ import annotations

import shutil
from datetime import datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.config import settings
from app.db.models import ChatMessage, Document, DocumentStatus, Flashcard, Notebook, QuizQuestion
from app.db.session import get_engine, get_session
from app.services.parser import parse_pdf_document
from app.services.retriever import delete_document_chunks, delete_notebook_chunks, index_chunks
from app.services.security import (
    INDEX_GUARD,
    UPLOAD_LIMITER,
    UploadSecurityError,
    delete_stored_pdf,
    get_client_key,
    resolve_workspace_id,
    save_uploaded_pdf,
)

router = APIRouter(prefix="/api/notebooks", tags=["notebooks"])
SessionDep = Annotated[Session, Depends(get_session)]


class NotebookCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=1000)


class NotebookOut(BaseModel):
    id: int
    title: str
    description: str
    created_at: datetime


class DocumentOut(BaseModel):
    id: int
    notebook_id: int
    filename: str
    page_count: int
    status: DocumentStatus
    error_msg: str | None = None
    created_at: datetime


def get_owned_notebook(
    session: Session,
    notebook_id: int,
    workspace_id: str,
) -> Notebook:
    """Fetch notebook ensuring it exists and belongs to the caller's workspace."""
    nb = session.get(Notebook, notebook_id)
    if nb is None or nb.owner_id != workspace_id:
        raise HTTPException(status_code=404, detail="Notebook not found.")
    return nb


def _to_notebook_out(nb: Notebook) -> NotebookOut:
    assert nb.id is not None
    return NotebookOut(
        id=nb.id,
        title=nb.title,
        description=nb.description,
        created_at=nb.created_at,
    )


def _to_document_out(doc: Document) -> DocumentOut:
    assert doc.id is not None
    return DocumentOut(
        id=doc.id,
        notebook_id=doc.notebook_id,
        filename=doc.filename,
        page_count=doc.page_count,
        status=doc.status,
        error_msg=doc.error_msg,
        created_at=doc.created_at,
    )


def _process_document_background(
    document_id: int,
    notebook_id: int,
    doc_name: str,
    stored_path: Path,
) -> None:
    """Parse PDF via Docling and index chunks in LanceDB inside a concurrency-guarded background task."""
    with Session(get_engine()) as session:
        doc = session.get(Document, document_id)
        if doc is None:
            return
        doc.status = DocumentStatus.PROCESSING
        doc.error_msg = None
        session.add(doc)
        session.commit()

        try:
            with INDEX_GUARD.acquire("PDF parsing and embedding"):
                chunks, page_count = parse_pdf_document(
                    pdf_path=stored_path,
                    notebook_id=notebook_id,
                    document_id=document_id,
                    doc_name=doc_name,
                )
                if not chunks:
                    raise ValueError("No selectable or OCR text could be extracted from this PDF.")

                index_chunks(chunks)

            doc.page_count = page_count
            doc.status = DocumentStatus.READY
            doc.error_msg = None
        except Exception as exc:  # noqa: BLE001
            doc.status = DocumentStatus.FAILED
            doc.error_msg = str(exc)[:900]
        finally:
            session.add(doc)
            session.commit()


@router.get("", response_model=list[NotebookOut])
def list_notebooks(request: Request, session: SessionDep) -> list[NotebookOut]:
    workspace_id = resolve_workspace_id(request)
    rows = session.exec(
        select(Notebook)
        .where(Notebook.owner_id == workspace_id)
        .order_by(Notebook.created_at.desc())
    ).all()
    return [_to_notebook_out(r) for r in rows]


@router.post("", response_model=NotebookOut, status_code=201)
def create_notebook(request: Request, body: NotebookCreate, session: SessionDep) -> NotebookOut:
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Notebook title cannot be empty.")
    workspace_id = resolve_workspace_id(request)
    nb = Notebook(owner_id=workspace_id, title=title, description=body.description.strip())
    session.add(nb)
    session.commit()
    session.refresh(nb)
    return _to_notebook_out(nb)


@router.get("/{notebook_id}", response_model=NotebookOut)
def get_notebook(notebook_id: int, request: Request, session: SessionDep) -> NotebookOut:
    nb = get_owned_notebook(session, notebook_id, resolve_workspace_id(request))
    return _to_notebook_out(nb)


@router.delete("/{notebook_id}")
def delete_notebook(notebook_id: int, request: Request, session: SessionDep) -> dict[str, str]:
    nb = get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    delete_notebook_chunks(notebook_id)

    docs = session.exec(select(Document).where(Document.notebook_id == notebook_id)).all()
    for doc in docs:
        delete_stored_pdf(doc.file_path)
        session.delete(doc)

    nb_upload_dir = (settings.uploads_dir / str(int(notebook_id))).resolve()
    if nb_upload_dir.is_relative_to(settings.uploads_dir.resolve()) and nb_upload_dir.exists():
        shutil.rmtree(nb_upload_dir, ignore_errors=True)

    for model_cls in (ChatMessage, Flashcard, QuizQuestion):
        rows = session.exec(select(model_cls).where(model_cls.notebook_id == notebook_id)).all()
        for row in rows:
            session.delete(row)

    session.delete(nb)
    session.commit()
    return {"status": "deleted"}


@router.get("/{notebook_id}/documents", response_model=list[DocumentOut])
def list_documents(notebook_id: int, request: Request, session: SessionDep) -> list[DocumentOut]:
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))
    docs = session.exec(
        select(Document)
        .where(Document.notebook_id == notebook_id)
        .order_by(Document.created_at.desc())
    ).all()
    return [_to_document_out(d) for d in docs]


@router.post("/{notebook_id}/documents", response_model=list[DocumentOut], status_code=202)
async def upload_documents(
    notebook_id: int,
    request: Request,
    background_tasks: BackgroundTasks,
    session: SessionDep,
    files: list[UploadFile] = File(...),
) -> list[DocumentOut]:
    UPLOAD_LIMITER.check(get_client_key(request))
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))

    created: list[DocumentOut] = []
    for upload in files:
        raw_bytes = await upload.read()
        try:
            safe_name, stored_path = save_uploaded_pdf(
                notebook_id=notebook_id,
                filename=upload.filename or "document.pdf",
                raw_bytes=raw_bytes,
            )
        except UploadSecurityError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        doc = Document(
            notebook_id=notebook_id,
            filename=safe_name,
            file_path=str(stored_path),
            page_count=0,
            status=DocumentStatus.PENDING,
        )
        session.add(doc)
        session.commit()
        session.refresh(doc)
        assert doc.id is not None

        background_tasks.add_task(
            _process_document_background,
            doc.id,
            notebook_id,
            safe_name,
            stored_path,
        )
        created.append(_to_document_out(doc))

    return created


@router.delete("/{notebook_id}/documents/{doc_id}")
def delete_document(
    notebook_id: int,
    doc_id: int,
    request: Request,
    session: SessionDep,
) -> dict[str, str]:
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request))
    doc = session.get(Document, doc_id)
    if doc is None or doc.notebook_id != notebook_id:
        raise HTTPException(status_code=404, detail="Document not found.")

    delete_document_chunks(doc_id)
    delete_stored_pdf(doc.file_path)
    session.delete(doc)
    session.commit()
    return {"status": "deleted"}


@router.get("/{notebook_id}/documents/{doc_id}/file")
def stream_document_pdf(
    notebook_id: int,
    doc_id: int,
    request: Request,
    session: SessionDep,
    workspace_id: str | None = None,
) -> FileResponse:
    get_owned_notebook(session, notebook_id, resolve_workspace_id(request, workspace_id))
    doc = session.get(Document, doc_id)
    if doc is None or doc.notebook_id != notebook_id:
        raise HTTPException(status_code=404, detail="Document not found.")

    file_path = Path(doc.file_path)
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="PDF file not found on disk.")

    return FileResponse(
        path=file_path,
        media_type="application/pdf",
        filename=doc.filename,
        headers={
            "Content-Disposition": f'inline; filename="{doc.filename}"',
            "Cache-Control": "private, max-age=3600",
        },
    )
