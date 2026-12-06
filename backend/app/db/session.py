"""SQLite engine management, table creation, and FastAPI session dependency."""

from __future__ import annotations

from collections.abc import Generator

from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, create_engine

from app.config import settings
from app.db import models as _models  # noqa: F401 - register SQLModel tables

_ENGINE: Engine | None = None


def get_engine() -> Engine:
    """Return cached SQLite engine, ensuring data directories exist."""
    global _ENGINE
    if _ENGINE is None:
        settings.ensure_data_dirs()
        _ENGINE = create_engine(
            f"sqlite:///{settings.sqlite_path}",
            connect_args={"check_same_thread": False},
            echo=False,
        )
    return _ENGINE


def reset_engine() -> None:
    """Dispose and clear cached engine (for test isolation)."""
    global _ENGINE
    if _ENGINE is not None:
        _ENGINE.dispose()
        _ENGINE = None


def init_db() -> None:
    """Create all SQLModel tables in SQLite and migrate additive columns idempotently."""
    engine = get_engine()
    SQLModel.metadata.create_all(engine)
    with engine.begin() as conn:
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(notebook)")).fetchall()}
        if "owner_id" not in cols:
            conn.execute(
                text("ALTER TABLE notebook ADD COLUMN owner_id VARCHAR(64) NOT NULL DEFAULT 'default'")
            )
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_notebook_owner_id ON notebook (owner_id)"))


def get_session() -> Generator[Session, None, None]:
    """Yield a scoped SQLModel Session per request."""
    with Session(get_engine()) as session:
        yield session
