"""Application settings using pydantic-settings (100% local Ollama + storage paths)."""

from __future__ import annotations

from pathlib import Path
from typing import Literal
from urllib.parse import urlparse, urlunparse

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration for StudyMate v2 backend."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    APP_NAME: str = "StudyMate v2 API"
    OLLAMA_BASE_URL: str = "http://localhost:11434"
    CHAT_MODEL: str = "llama3.1:8b"
    EMBED_MODEL: str = "nomic-embed-text"
    OLLAMA_NUM_CTX: int = 16384
    DATA_DIR: str = "../data"

    CORS_ORIGINS: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]
    CORS_ALLOW_ORIGIN_REGEX: str | None = None

    OLLAMA_TIMEOUT_SECONDS: float = 120.0
    OLLAMA_KEEP_ALIVE: str = "15m"
    OLLAMA_CHAT_NUM_PREDICT: int = 1024
    OLLAMA_JSON_NUM_PREDICT: int = 1200
    SUMMARY_MAX_CONTEXT_CHARS: int = 6500
    STUDY_MAX_CONTEXT_CHARS: int = 4500
    PDF_PARSER_MODE: Literal["auto", "fast", "full"] = "auto"
    MAX_UPLOAD_SIZE_MB: int = 100
    FLASHRANK_MODEL: str = "ms-marco-MiniLM-L-12-v2"
    CHUNK_TARGET_TOKENS: int = 450
    CHUNK_OVERLAP_TOKENS: int = 64
    RETRIEVAL_CANDIDATES: int = 20
    RERANK_TOP_K: int = 5

    @property
    def ollama_request_base_url(self) -> str:
        """Normalize localhost -> 127.0.0.1 for requests to avoid Windows IPv6 connect stalls."""
        raw = self.OLLAMA_BASE_URL.rstrip("/")
        parsed = urlparse(raw)
        if parsed.hostname == "localhost":
            netloc = f"127.0.0.1:{parsed.port}" if parsed.port else "127.0.0.1"
            return urlunparse(parsed._replace(netloc=netloc)).rstrip("/")
        return raw

    @property
    def max_upload_size_bytes(self) -> int:
        return self.MAX_UPLOAD_SIZE_MB * 1024 * 1024

    @property
    def data_path(self) -> Path:
        raw = Path(self.DATA_DIR)
        if raw.is_absolute():
            return raw
        backend_root = Path(__file__).resolve().parent.parent
        return (backend_root / raw).resolve()

    @property
    def sqlite_path(self) -> Path:
        return self.data_path / "studymate.db"

    @property
    def lancedb_dir(self) -> Path:
        return self.data_path / "lancedb"

    @property
    def uploads_dir(self) -> Path:
        return self.data_path / "uploads"

    @property
    def flashrank_cache_dir(self) -> Path:
        return self.data_path / "flashrank_cache"

    def ensure_data_dirs(self) -> None:
        """Create local storage directories for SQLite, LanceDB, uploads, and FlashRank."""
        for directory in (
            self.data_path,
            self.lancedb_dir,
            self.uploads_dir,
            self.flashrank_cache_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


settings = Settings()
