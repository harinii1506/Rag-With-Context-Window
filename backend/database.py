"""SQLite persistence layer for CogniRAG workspaces, documents, chunks, chat, study, and settings."""

from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.config import (
    DB_PATH,
    DEFAULT_CHUNK_OVERLAP,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_MODEL,
    DEFAULT_TOP_K,
    ensure_data_dirs,
)

DEFAULT_WORKSPACES = [
    ("College Notes", "Lecture slides, exam prep, and academic coursework."),
    ("Programming Projects", "Architecture docs, API specs, and engineering notes."),
    ("Research", "Papers, literature reviews, and experimental findings."),
    ("Personal Learning", "Books, tutorials, and self-paced study notes."),
]

DEFAULT_SETTINGS: dict[str, Any] = {
    "default_model": DEFAULT_MODEL,
    "font_scale": "standard",
    "theme": "warm-cream",
    "response_style": "balanced",
    "rag_top_k": DEFAULT_TOP_K,
    "chunk_size": DEFAULT_CHUNK_SIZE,
    "chunk_overlap": DEFAULT_CHUNK_OVERLAP,
    "reduced_motion": None,
    "enable_3d": True,
}


def utc_now() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    """Generate a URL-safe UUID4 string."""
    return str(uuid.uuid4())


@contextmanager
def get_conn(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    """Yield a configured SQLite connection with foreign keys enabled."""
    target = db_path or DB_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> None:
    """Create tables and seed default workspaces and settings idempotently."""
    ensure_data_dirs()
    with get_conn(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                description TEXT NOT NULL DEFAULT '',
                system_prompt TEXT NOT NULL DEFAULT '',
                rag_enabled_default INTEGER NOT NULL DEFAULT 1,
                top_k INTEGER NOT NULL DEFAULT 5,
                chunk_size INTEGER NOT NULL DEFAULT 900,
                chunk_overlap INTEGER NOT NULL DEFAULT 150,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS documents (
                id TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL,
                filename TEXT NOT NULL,
                file_ext TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                file_hash TEXT NOT NULL,
                stored_path TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                chunk_count INTEGER NOT NULL DEFAULT 0,
                page_count INTEGER NOT NULL DEFAULT 0,
                error_message TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
                UNIQUE (workspace_id, file_hash)
            );

            CREATE TABLE IF NOT EXISTS chunks (
                id TEXT PRIMARY KEY,
                document_id TEXT NOT NULL,
                workspace_id TEXT NOT NULL,
                chunk_index INTEGER NOT NULL,
                page_number INTEGER,
                section_label TEXT,
                content TEXT NOT NULL,
                char_count INTEGER NOT NULL,
                vector_index INTEGER NOT NULL DEFAULT -1,
                FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
                FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_chunks_workspace ON chunks(workspace_id);
            CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);

            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL,
                title TEXT NOT NULL,
                previous_interaction_id TEXT,
                model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
                rag_enabled INTEGER NOT NULL DEFAULT 1,
                answer_mode TEXT NOT NULL DEFAULT 'hybrid',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_conversations_workspace ON conversations(workspace_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                sources_json TEXT NOT NULL DEFAULT '[]',
                interaction_id TEXT,
                status TEXT NOT NULL DEFAULT 'completed',
                error_message TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at ASC);

            CREATE TABLE IF NOT EXISTS study_items (
                id TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL,
                item_type TEXT NOT NULL CHECK(item_type IN ('mcq', 'flashcard', 'summary')),
                title TEXT NOT NULL,
                document_ids_json TEXT NOT NULL DEFAULT '[]',
                payload_json TEXT NOT NULL,
                progress_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_study_workspace ON study_items(workspace_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        now = utc_now()
        conv_cols = {
            r[1] for r in conn.execute("PRAGMA table_info(conversations)").fetchall()
        }
        if "answer_mode" not in conv_cols:
            conn.execute(
                "ALTER TABLE conversations ADD COLUMN answer_mode TEXT NOT NULL DEFAULT 'hybrid'"
            )

        ws_count = conn.execute("SELECT COUNT(*) FROM workspaces").fetchone()[0]
        if ws_count == 0:
            for name, desc in DEFAULT_WORKSPACES:
                conn.execute(
                    """
                    INSERT INTO workspaces (id, name, description, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (new_id(), name, desc, now, now),
                )

        for key, value in DEFAULT_SETTINGS.items():
            existing = conn.execute("SELECT 1 FROM settings WHERE key = ?", (key,)).fetchone()
            if not existing:
                conn.execute(
                    "INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
                    (key, json.dumps(value), now),
                )


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    """Convert sqlite3.Row to plain dictionary."""
    if row is None:
        return None
    return dict(row)


def get_all_settings(conn: sqlite3.Connection) -> dict[str, Any]:
    """Load all persisted application settings merged with defaults."""
    result = dict(DEFAULT_SETTINGS)
    rows = conn.execute("SELECT key, value_json FROM settings").fetchall()
    for row in rows:
        try:
            result[row["key"]] = json.loads(row["value_json"])
        except json.JSONDecodeError:
            result[row["key"]] = row["value_json"]
    return result


def update_settings(conn: sqlite3.Connection, updates: dict[str, Any]) -> dict[str, Any]:
    """Persist provided setting keys and return updated settings dictionary."""
    now = utc_now()
    for key, value in updates.items():
        if key not in DEFAULT_SETTINGS:
            continue
        conn.execute(
            """
            INSERT INTO settings (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
            """,
            (key, json.dumps(value), now),
        )
    return get_all_settings(conn)
