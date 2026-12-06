"""Local document upload security, workspace isolation, rate limiting, and concurrency guards."""

from __future__ import annotations

import os
import re
import threading
import time
import uuid
from collections import defaultdict, deque
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from fastapi import HTTPException, Request

from app.config import settings

_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")
_UNSAFE_CHARS_RE = re.compile(r"[^A-Za-z0-9._ -]")
_WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")


class UploadSecurityError(ValueError):
    """Raised when an uploaded file fails validation or path-safety checks."""


class SlidingRateLimiter:
    """Thread-safe sliding-window rate limiter keyed by client IP / workspace."""

    def __init__(self, limit: int, window_seconds: int) -> None:
        self.limit = max(1, int(limit))
        self.window_seconds = max(1, int(window_seconds))
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, key: str) -> None:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._buckets[key]
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= self.limit:
                retry_s = int(max(1.0, self.window_seconds - (now - q[0]) + 0.99))
                raise HTTPException(
                    status_code=429,
                    detail=f"Too many requests. Please wait {retry_s}s and try again.",
                )
            q.append(now)
            if len(self._buckets) > 4096:
                stale = [k for k, v in self._buckets.items() if not v or v[-1] <= cutoff]
                for k in stale:
                    del self._buckets[k]


class ConcurrencyLimiter:
    """Bounded semaphore guard for heavy CPU/LLM tasks under multi-user traffic."""

    def __init__(self, max_workers: int, timeout_seconds: float = 15.0) -> None:
        self._sem = threading.BoundedSemaphore(max(1, int(max_workers)))
        self._timeout = max(0.1, float(timeout_seconds))

    @contextmanager
    def acquire(self, task_name: str) -> Iterator[None]:
        if not self._sem.acquire(timeout=self._timeout):
            raise HTTPException(
                status_code=503,
                detail=f"Server is busy handling {task_name}. Please try again shortly.",
            )
        try:
            yield
        finally:
            self._sem.release()


UPLOAD_LIMITER = SlidingRateLimiter(limit=12, window_seconds=60)
QUERY_LIMITER = SlidingRateLimiter(limit=35, window_seconds=60)
INDEX_GUARD = ConcurrencyLimiter(max_workers=2, timeout_seconds=30.0)


def get_client_key(request: Request) -> str:
    """Extract client key supporting reverse-proxy X-Forwarded-For headers."""
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if forwarded:
        return forwarded[:64]
    return request.client.host if request.client else "local"


def resolve_workspace_id(request: Request, query_workspace_id: str | None = None) -> str:
    """Resolve per-browser workspace token from header or query param, defaulting to 'default'."""
    raw = request.headers.get("x-workspace-id") or query_workspace_id or ""
    candidate = raw.strip()
    if candidate and _WORKSPACE_ID_RE.match(candidate):
        return candidate
    return "default"


def sanitize_filename(filename: str) -> str:
    """Sanitize an uploaded filename against path traversal, control chars, and invalid extensions."""
    raw = (filename or "document.pdf").replace("\\", "/")
    base = os.path.basename(raw)
    base = _CONTROL_CHARS_RE.sub("", base)
    base = base.replace("..", "_")
    cleaned = _UNSAFE_CHARS_RE.sub("_", base).strip(" .")
    if not cleaned:
        cleaned = "document.pdf"
    if not cleaned.lower().endswith(".pdf"):
        cleaned = f"{cleaned}.pdf"
    return cleaned[:120]


def validate_pdf_bytes(
    raw_bytes: bytes,
    filename: str,
    max_size_bytes: int | None = None,
) -> None:
    """Verify non-empty PDF payload, %PDF- magic header, and max file size."""
    if not raw_bytes:
        raise UploadSecurityError(f"{filename}: Uploaded file is empty.")

    limit = max_size_bytes if max_size_bytes is not None else settings.max_upload_size_bytes
    if len(raw_bytes) > limit:
        max_mb = round(limit / (1024 * 1024), 2)
        raise UploadSecurityError(
            f"{filename}: File size ({len(raw_bytes)} bytes) exceeds max allowed ({max_mb} MB)."
        )

    if b"%PDF-" not in raw_bytes[:1024]:
        raise UploadSecurityError(
            f"{filename}: Invalid file signature (missing %PDF- magic bytes)."
        )


def save_uploaded_pdf(
    notebook_id: int,
    filename: str,
    raw_bytes: bytes,
    max_size_bytes: int | None = None,
) -> tuple[str, Path]:
    """Validate and store an uploaded PDF safely inside `data/uploads/{notebook_id}/`."""
    if notebook_id < 1:
        raise UploadSecurityError("notebook_id must be a positive integer.")

    safe_name = sanitize_filename(filename)
    validate_pdf_bytes(raw_bytes, safe_name, max_size_bytes=max_size_bytes)

    settings.ensure_data_dirs()
    notebook_dir = (settings.uploads_dir / str(int(notebook_id))).resolve()
    uploads_root = settings.uploads_dir.resolve()
    if not notebook_dir.is_relative_to(uploads_root):
        raise UploadSecurityError("Invalid upload target directory.")
    notebook_dir.mkdir(parents=True, exist_ok=True)

    stored_name = f"{uuid.uuid4().hex}_{safe_name}"
    dest_path = (notebook_dir / stored_name).resolve()
    if not dest_path.is_relative_to(notebook_dir):
        raise UploadSecurityError("Path traversal detected in destination path.")

    dest_path.write_bytes(raw_bytes)
    return safe_name, dest_path


def delete_stored_pdf(file_path: str | Path) -> None:
    """Safely delete a stored PDF if it lies strictly inside `settings.uploads_dir`."""
    uploads_root = settings.uploads_dir.resolve()
    target = Path(file_path).resolve()
    if target.is_relative_to(uploads_root) and target.is_file():
        target.unlink(missing_ok=True)
