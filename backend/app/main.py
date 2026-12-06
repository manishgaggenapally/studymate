"""FastAPI application entrypoint for StudyMate v2."""

from __future__ import annotations

import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.chat import router as chat_router
from app.api.health import router as health_router
from app.api.notebooks import router as notebooks_router
from app.api.study import router as study_router
from app.config import settings
from app.db.session import init_db
from app.services.retriever import warmup_retriever


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Initialize data directories, SQLite tables, and non-blocking model warmup."""
    settings.ensure_data_dirs()
    init_db()
    threading.Thread(target=warmup_retriever, daemon=True, name="studymate-warmup").start()
    yield


app = FastAPI(title=settings.APP_NAME, version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=settings.CORS_ALLOW_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health_router)
app.include_router(notebooks_router)
app.include_router(chat_router)
app.include_router(study_router)
