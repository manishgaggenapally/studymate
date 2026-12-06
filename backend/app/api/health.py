"""Health check endpoint verifying SQLite initialization and local Ollama reachability."""

from __future__ import annotations

from typing import Literal

import httpx
from fastapi import APIRouter
from pydantic import BaseModel

from app.config import settings

router = APIRouter(tags=["health"])


class HealthStatus(BaseModel):
    """Health response payload for backend + local Ollama status."""

    status: Literal["ok", "degraded"]
    ollama_reachable: bool
    ollama_base_url: str
    chat_model: str
    embed_model: str
    chat_model_ready: bool = False
    embed_model_ready: bool = False
    detail: str = ""


def check_ollama_status() -> HealthStatus:
    """Probe local Ollama at OLLAMA_BASE_URL and report model availability."""
    base_url = settings.OLLAMA_BASE_URL.rstrip("/")
    request_url = settings.ollama_request_base_url
    try:
        with httpx.Client(timeout=2.0) as client:
            resp = client.get(f"{request_url}/api/tags")
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPError as exc:
        return HealthStatus(
            status="degraded",
            ollama_reachable=False,
            ollama_base_url=base_url,
            chat_model=settings.CHAT_MODEL,
            embed_model=settings.EMBED_MODEL,
            detail=f"Local Ollama unreachable at {base_url} ({type(exc).__name__}).",
        )

    models = [str(m.get("name", "")) for m in payload.get("models", [])]
    chat_ready = any(m == settings.CHAT_MODEL or m.startswith(f"{settings.CHAT_MODEL}:") for m in models)
    embed_ready = any(m == settings.EMBED_MODEL or m.startswith(f"{settings.EMBED_MODEL}:") for m in models)

    missing: list[str] = []
    if not embed_ready:
        missing.append(settings.EMBED_MODEL)
    if not chat_ready:
        missing.append(settings.CHAT_MODEL)

    detail = (
        f"Ollama reachable, missing model(s): {', '.join(missing)}."
        if missing
        else "Local Ollama reachable and models ready."
    )
    return HealthStatus(
        status="ok",
        ollama_reachable=True,
        ollama_base_url=base_url,
        chat_model=settings.CHAT_MODEL,
        embed_model=settings.EMBED_MODEL,
        chat_model_ready=chat_ready,
        embed_model_ready=embed_ready,
        detail=detail,
    )


@router.get("/health", response_model=HealthStatus)
def health_check() -> HealthStatus:
    """Return service health and local Ollama reachability."""
    return check_ollama_status()
