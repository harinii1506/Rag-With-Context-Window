"""FastAPI backend server for CogniRAG."""

from __future__ import annotations

import json
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Literal

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import (
    DEFAULT_MODEL,
    PROJECT_ROOT,
    SUPPORTED_MODEL_IDS,
    SUPPORTED_MODELS,
    is_api_key_configured,
)
from backend.database import (
    get_all_settings,
    get_conn,
    init_db,
    new_id,
    row_to_dict,
    update_settings,
    utc_now,
)
from backend.gemini_client import (
    GeminiServiceError,
    create_interaction,
    stream_interaction,
)
from backend.pdf_exporter import build_conversation_pdf
from backend.rag_engine import (
    FAISS_AVAILABLE,
    DocumentValidationError,
    build_general_instruction,
    build_hybrid_prompt_and_instruction,
    build_rag_prompt_and_instruction,
    clear_workspace_storage,
    delete_workspace_storage,
    ingest_document,
    reindex_document,
    remove_document_vectors,
    retrieve_relevant_chunks,
)
from backend.study_engine import StudyGenerationError, generate_study_item, serialize_study_row


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="CogniRAG API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class WorkspaceCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    system_prompt: str = Field(default="", max_length=1500)
    rag_enabled_default: bool = True
    top_k: int = Field(default=5, ge=1, le=20)
    chunk_size: int = Field(default=900, ge=250, le=3000)
    chunk_overlap: int = Field(default=150, ge=0, le=1000)


class WorkspaceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    system_prompt: str | None = Field(default=None, max_length=1500)
    rag_enabled_default: bool | None = None
    top_k: int | None = Field(default=None, ge=1, le=20)
    chunk_size: int | None = Field(default=None, ge=250, le=3000)
    chunk_overlap: int | None = Field(default=None, ge=0, le=1000)


AnswerMode = Literal["general", "document_rag", "hybrid"]


class ConversationCreate(BaseModel):
    title: str = Field(default="New Conversation", min_length=1, max_length=140)
    model: str | None = None
    rag_enabled: bool | None = None
    mode: AnswerMode | None = None


class ConversationUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=140)
    model: str | None = None
    rag_enabled: bool | None = None
    mode: AnswerMode | None = None


class ChatMessageCreate(BaseModel):
    content: str = Field(..., min_length=1, max_length=24000)
    rag_enabled: bool | None = None
    mode: AnswerMode | None = None
    model: str | None = None
    top_k: int | None = Field(default=None, ge=1, le=20)
    stream: bool = True


class ChatMessageEdit(BaseModel):
    content: str = Field(..., min_length=1, max_length=24000)
    rag_enabled: bool | None = None
    mode: AnswerMode | None = None
    model: str | None = None
    stream: bool = True


class RegenerateRequest(BaseModel):
    rag_enabled: bool | None = None
    mode: AnswerMode | None = None
    model: str | None = None
    stream: bool = True


class StopMessageRequest(BaseModel):
    partial_content: str = Field(default="", max_length=40000)


class RagSearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=4000)
    top_k: int = Field(default=5, ge=1, le=20)


class StudyGenerateRequest(BaseModel):
    item_type: str = Field(..., pattern="^(mcq|flashcard|summary)$")
    document_ids: list[str] | None = None
    count: int = Field(default=5, ge=3, le=15)
    topic: str = Field(default="", max_length=200)
    model: str | None = None


class StudyProgressUpdate(BaseModel):
    progress: dict[str, Any]


class SettingsUpdate(BaseModel):
    default_model: str | None = None
    font_scale: str | None = Field(default=None, pattern="^(compact|standard|comfortable)$")
    theme: str | None = Field(default=None, pattern="^(warm-cream|soft-parchment)$")
    response_style: str | None = Field(default=None, pattern="^(balanced|concise|detailed)$")
    rag_top_k: int | None = Field(default=None, ge=1, le=20)
    chunk_size: int | None = Field(default=None, ge=250, le=3000)
    chunk_overlap: int | None = Field(default=None, ge=0, le=1000)
    reduced_motion: bool | None = None
    clear_reduced_motion_override: bool = False
    enable_3d: bool | None = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _serialize_workspace(row: sqlite3.Row, conn: sqlite3.Connection) -> dict[str, Any]:
    ws = dict(row)
    ws["rag_enabled_default"] = bool(ws["rag_enabled_default"])
    doc_count = conn.execute(
        "SELECT COUNT(*) FROM documents WHERE workspace_id = ?", (ws["id"],)
    ).fetchone()[0]
    indexed_count = conn.execute(
        "SELECT COUNT(*) FROM documents WHERE workspace_id = ? AND status = 'indexed'", (ws["id"],)
    ).fetchone()[0]
    conv_count = conn.execute(
        "SELECT COUNT(*) FROM conversations WHERE workspace_id = ?", (ws["id"],)
    ).fetchone()[0]
    ws["document_count"] = doc_count
    ws["indexed_document_count"] = indexed_count
    ws["conversation_count"] = conv_count
    return ws


def _serialize_message(row: sqlite3.Row) -> dict[str, Any]:
    msg = dict(row)
    try:
        msg["sources"] = json.loads(msg.pop("sources_json") or "[]")
    except json.JSONDecodeError:
        msg["sources"] = []
    return msg


def _serialize_conversation(row: sqlite3.Row, conn: sqlite3.Connection) -> dict[str, Any]:
    conv = dict(row)
    conv["rag_enabled"] = bool(conv["rag_enabled"])
    conv["mode"] = conv.pop("answer_mode", None) or ("hybrid" if conv["rag_enabled"] else "general")
    msg_count = conn.execute(
        "SELECT COUNT(*) FROM messages WHERE conversation_id = ?", (conv["id"],)
    ).fetchone()[0]
    last_row = conn.execute(
        "SELECT content, role FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1",
        (conv["id"],),
    ).fetchone()
    conv["message_count"] = msg_count
    conv["preview"] = (last_row["content"][:90] if last_row else "")
    return conv


def _require_workspace(conn: sqlite3.Connection, workspace_id: str) -> sqlite3.Row:
    ws = conn.execute("SELECT * FROM workspaces WHERE id = ?", (workspace_id,)).fetchone()
    if ws is None:
        raise HTTPException(status_code=404, detail="Workspace not found.")
    return ws


def _require_conversation(conn: sqlite3.Connection, conv_id: str) -> sqlite3.Row:
    conv = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return conv


def _validate_model(model: str | None, fallback: str = DEFAULT_MODEL) -> str:
    chosen = (model or fallback or DEFAULT_MODEL).strip()
    if chosen not in SUPPORTED_MODEL_IDS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported Gemini model '{chosen}'. Supported models: {sorted(SUPPORTED_MODEL_IDS)}",
        )
    return chosen


def _auto_title_from_text(text: str) -> str:
    cleaned = " ".join(text.strip().split())
    if len(cleaned) <= 52:
        return cleaned or "New Conversation"
    return cleaned[:49].rstrip() + "..."


def _sse_event(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload)}\n\n"


# ---------------------------------------------------------------------------
# Health & Settings
# ---------------------------------------------------------------------------


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    with get_conn() as conn:
        ws_count = conn.execute("SELECT COUNT(*) FROM workspaces").fetchone()[0]
    return {
        "status": "ok",
        "api_key_configured": is_api_key_configured(),
        "default_model": DEFAULT_MODEL,
        "supported_models": SUPPORTED_MODELS,
        "vector_backend": "faiss" if FAISS_AVAILABLE else "numpy",
        "faiss_available": FAISS_AVAILABLE,
        "workspace_count": ws_count,
    }


@app.get("/api/settings")
def api_get_settings() -> dict[str, Any]:
    with get_conn() as conn:
        return {
            "settings": get_all_settings(conn),
            "supported_models": SUPPORTED_MODELS,
            "default_model": DEFAULT_MODEL,
        }


@app.put("/api/settings")
def api_update_settings(body: SettingsUpdate) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if body.default_model is not None:
        updates["default_model"] = _validate_model(body.default_model)
    if body.font_scale is not None:
        updates["font_scale"] = body.font_scale
    if body.theme is not None:
        updates["theme"] = body.theme
    if body.response_style is not None:
        updates["response_style"] = body.response_style
    if body.rag_top_k is not None:
        updates["rag_top_k"] = body.rag_top_k
    if body.chunk_size is not None:
        updates["chunk_size"] = body.chunk_size
    if body.chunk_overlap is not None:
        updates["chunk_overlap"] = body.chunk_overlap
    if body.clear_reduced_motion_override:
        updates["reduced_motion"] = None
    elif body.reduced_motion is not None:
        updates["reduced_motion"] = body.reduced_motion
    if body.enable_3d is not None:
        updates["enable_3d"] = body.enable_3d

    with get_conn() as conn:
        settings = update_settings(conn, updates)
    return {"settings": settings, "supported_models": SUPPORTED_MODELS}


# ---------------------------------------------------------------------------
# Workspaces
# ---------------------------------------------------------------------------


@app.get("/api/workspaces")
def list_workspaces() -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM workspaces ORDER BY created_at ASC").fetchall()
        return {"workspaces": [_serialize_workspace(r, conn) for r in rows]}


@app.post("/api/workspaces", status_code=201)
def create_workspace(body: WorkspaceCreate) -> dict[str, Any]:
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Workspace name cannot be blank.")
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT id FROM workspaces WHERE name = ? COLLATE NOCASE", (name,)
        ).fetchone()
        if existing:
            raise HTTPException(status_code=409, detail=f"Workspace '{name}' already exists.")
        ws_id = new_id()
        now = utc_now()
        conn.execute(
            """
            INSERT INTO workspaces (
                id, name, description, system_prompt, rag_enabled_default,
                top_k, chunk_size, chunk_overlap, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ws_id,
                name,
                body.description.strip(),
                body.system_prompt.strip(),
                1 if body.rag_enabled_default else 0,
                body.top_k,
                body.chunk_size,
                min(body.chunk_overlap, body.chunk_size // 2),
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM workspaces WHERE id = ?", (ws_id,)).fetchone()
        return {"workspace": _serialize_workspace(row, conn)}


@app.patch("/api/workspaces/{workspace_id}")
def update_workspace(workspace_id: str, body: WorkspaceUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        ws = _require_workspace(conn, workspace_id)
        name = body.name.strip() if body.name is not None else ws["name"]
        if not name:
            raise HTTPException(status_code=400, detail="Workspace name cannot be blank.")
        dup = conn.execute(
            "SELECT id FROM workspaces WHERE name = ? COLLATE NOCASE AND id != ?",
            (name, workspace_id),
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail=f"Workspace '{name}' already exists.")

        chunk_size = body.chunk_size if body.chunk_size is not None else ws["chunk_size"]
        chunk_overlap = (
            body.chunk_overlap if body.chunk_overlap is not None else ws["chunk_overlap"]
        )
        chunk_overlap = min(chunk_overlap, chunk_size // 2)

        conn.execute(
            """
            UPDATE workspaces
            SET name = ?, description = ?, system_prompt = ?, rag_enabled_default = ?,
                top_k = ?, chunk_size = ?, chunk_overlap = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name,
                body.description.strip() if body.description is not None else ws["description"],
                body.system_prompt.strip() if body.system_prompt is not None else ws["system_prompt"],
                (
                    (1 if body.rag_enabled_default else 0)
                    if body.rag_enabled_default is not None
                    else ws["rag_enabled_default"]
                ),
                body.top_k if body.top_k is not None else ws["top_k"],
                chunk_size,
                chunk_overlap,
                utc_now(),
                workspace_id,
            ),
        )
        updated = conn.execute("SELECT * FROM workspaces WHERE id = ?", (workspace_id,)).fetchone()
        return {"workspace": _serialize_workspace(updated, conn)}


@app.delete("/api/workspaces/{workspace_id}")
def delete_workspace(workspace_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        total = conn.execute("SELECT COUNT(*) FROM workspaces").fetchone()[0]
        if total <= 1:
            raise HTTPException(
                status_code=400,
                detail="Cannot delete the only remaining workspace.",
            )
        conn.execute("DELETE FROM workspaces WHERE id = ?", (workspace_id,))
    delete_workspace_storage(workspace_id)
    return {"deleted": True, "workspace_id": workspace_id}


# ---------------------------------------------------------------------------
# Documents & RAG
# ---------------------------------------------------------------------------


@app.get("/api/workspaces/{workspace_id}/documents")
def list_documents(workspace_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        rows = conn.execute(
            "SELECT * FROM documents WHERE workspace_id = ? ORDER BY created_at DESC",
            (workspace_id,),
        ).fetchall()
        return {"documents": [dict(r) for r in rows]}


@app.post("/api/workspaces/{workspace_id}/documents")
async def upload_documents(
    workspace_id: str,
    files: list[UploadFile] = File(...),
) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="No files provided.")

    with get_conn() as conn:
        ws = _require_workspace(conn, workspace_id)
        settings = get_all_settings(conn)
        chunk_size = ws["chunk_size"] or settings["chunk_size"]
        chunk_overlap = ws["chunk_overlap"] or settings["chunk_overlap"]

        results: list[dict[str, Any]] = []
        errors: list[dict[str, str]] = []

        for upload in files:
            raw_name = upload.filename or "document"
            try:
                content = await upload.read()
                doc = ingest_document(
                    conn,
                    workspace_id=workspace_id,
                    filename=raw_name,
                    file_bytes=content,
                    chunk_size=chunk_size,
                    chunk_overlap=chunk_overlap,
                )
                results.append(doc)
                if doc.get("status") == "error":
                    errors.append(
                        {"filename": raw_name, "error": doc.get("error_message") or "Indexing failed."}
                    )
            except DocumentValidationError as exc:
                errors.append({"filename": raw_name, "error": exc.message})
            except GeminiServiceError as exc:
                errors.append({"filename": raw_name, "error": exc.message})
            except Exception as exc:
                errors.append({"filename": raw_name, "error": str(exc)})
            finally:
                await upload.close()

    if not results and errors:
        raise HTTPException(status_code=400, detail=errors[0]["error"])
    return {"documents": results, "errors": errors}


@app.post("/api/workspaces/{workspace_id}/documents/{doc_id}/reindex")
def api_reindex_document(workspace_id: str, doc_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        ws = _require_workspace(conn, workspace_id)
        settings = get_all_settings(conn)
        try:
            doc = reindex_document(
                conn,
                workspace_id=workspace_id,
                doc_id=doc_id,
                chunk_size=ws["chunk_size"] or settings["chunk_size"],
                chunk_overlap=ws["chunk_overlap"] or settings["chunk_overlap"],
            )
            return {"document": doc}
        except DocumentValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except GeminiServiceError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@app.delete("/api/workspaces/{workspace_id}/documents/{doc_id}")
def api_delete_document(workspace_id: str, doc_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        doc = conn.execute(
            "SELECT * FROM documents WHERE id = ? AND workspace_id = ?",
            (doc_id, workspace_id),
        ).fetchone()
        if doc is None:
            raise HTTPException(status_code=404, detail="Document not found.")

        chunk_rows = conn.execute(
            "SELECT id FROM chunks WHERE document_id = ? AND workspace_id = ?",
            (doc_id, workspace_id),
        ).fetchall()
        chunk_ids = {r["id"] for r in chunk_rows}

        conn.execute("DELETE FROM documents WHERE id = ? AND workspace_id = ?", (doc_id, workspace_id))
        remove_document_vectors(workspace_id, chunk_ids)

        stored_path = Path(doc["stored_path"])
        if stored_path.exists():
            stored_path.unlink(missing_ok=True)

    return {"deleted": True, "document_id": doc_id}


@app.delete("/api/workspaces/{workspace_id}/documents")
def api_clear_workspace_documents(workspace_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        conn.execute("DELETE FROM chunks WHERE workspace_id = ?", (workspace_id,))
        conn.execute("DELETE FROM documents WHERE workspace_id = ?", (workspace_id,))
    clear_workspace_storage(workspace_id)
    return {"cleared": True, "workspace_id": workspace_id}


@app.post("/api/workspaces/{workspace_id}/rag/search")
def api_rag_search(workspace_id: str, body: RagSearchRequest) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        try:
            chunks = retrieve_relevant_chunks(
                conn,
                workspace_id=workspace_id,
                query=body.query,
                top_k=body.top_k,
            )
            return {"query": body.query, "results": chunks}
        except GeminiServiceError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


# ---------------------------------------------------------------------------
# Conversations & Chat
# ---------------------------------------------------------------------------


@app.get("/api/workspaces/{workspace_id}/conversations")
def list_conversations(
    workspace_id: str,
    q: str = Query(default="", max_length=200),
) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        search = q.strip()
        if search:
            like = f"%{search}%"
            rows = conn.execute(
                """
                SELECT DISTINCT c.*
                FROM conversations c
                LEFT JOIN messages m ON m.conversation_id = c.id
                WHERE c.workspace_id = ?
                  AND (c.title LIKE ? COLLATE NOCASE OR m.content LIKE ? COLLATE NOCASE)
                ORDER BY c.updated_at DESC
                """,
                (workspace_id, like, like),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM conversations WHERE workspace_id = ? ORDER BY updated_at DESC",
                (workspace_id,),
            ).fetchall()
        return {"conversations": [_serialize_conversation(r, conn) for r in rows]}


@app.post("/api/workspaces/{workspace_id}/conversations", status_code=201)
def create_conversation(workspace_id: str, body: ConversationCreate) -> dict[str, Any]:
    with get_conn() as conn:
        ws = _require_workspace(conn, workspace_id)
        settings = get_all_settings(conn)
        model = _validate_model(body.model, fallback=settings["default_model"])
        if body.mode is not None:
            mode: AnswerMode = body.mode
        elif body.rag_enabled is not None:
            mode = "document_rag" if body.rag_enabled else "general"
        else:
            mode = "hybrid" if ws["rag_enabled_default"] else "general"
        rag_enabled = mode != "general"
        conv_id = new_id()
        now = utc_now()
        conn.execute(
            """
            INSERT INTO conversations (
                id, workspace_id, title, previous_interaction_id, model, rag_enabled, answer_mode, created_at, updated_at
            ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)
            """,
            (
                conv_id,
                workspace_id,
                body.title.strip() or "New Conversation",
                model,
                1 if rag_enabled else 0,
                mode,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
        return {"conversation": _serialize_conversation(row, conn)}


@app.get("/api/conversations/{conv_id}")
def get_conversation(conv_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        conv = _require_conversation(conn, conv_id)
        msgs = conn.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
            (conv_id,),
        ).fetchall()
        return {
            "conversation": _serialize_conversation(conv, conn),
            "messages": [_serialize_message(m) for m in msgs],
        }


@app.patch("/api/conversations/{conv_id}")
def update_conversation(conv_id: str, body: ConversationUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        conv = _require_conversation(conn, conv_id)
        title = body.title.strip() if body.title is not None else conv["title"]
        if not title:
            raise HTTPException(status_code=400, detail="Conversation title cannot be empty.")
        model = _validate_model(body.model, fallback=conv["model"]) if body.model else conv["model"]
        existing_mode = conv["answer_mode"] if "answer_mode" in conv.keys() else ("hybrid" if conv["rag_enabled"] else "general")
        if body.mode is not None:
            mode: AnswerMode = body.mode
        elif body.rag_enabled is not None:
            mode = "document_rag" if body.rag_enabled else "general"
        else:
            mode = existing_mode
        rag_enabled = 1 if mode != "general" else 0
        conn.execute(
            "UPDATE conversations SET title = ?, model = ?, rag_enabled = ?, answer_mode = ?, updated_at = ? WHERE id = ?",
            (title, model, rag_enabled, mode, utc_now(), conv_id),
        )
        updated = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
        return {"conversation": _serialize_conversation(updated, conn)}


@app.delete("/api/conversations/{conv_id}")
def delete_conversation(conv_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_conversation(conn, conv_id)
        conn.execute("DELETE FROM conversations WHERE id = ?", (conv_id,))
    return {"deleted": True, "conversation_id": conv_id}


@app.delete("/api/workspaces/{workspace_id}/conversations")
def clear_workspace_conversations(workspace_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        conn.execute("DELETE FROM conversations WHERE workspace_id = ?", (workspace_id,))
    return {"cleared": True, "workspace_id": workspace_id}


class PreparedTurn:
    """Resolved mode, prompt, system instruction, and optional direct reply for a chat turn."""

    def __init__(
        self,
        *,
        model: str,
        prompt: str,
        system_instruction: str | None,
        mode: AnswerMode,
        rag_enabled: bool,
        sources: list[dict[str, Any]],
        direct_reply: str | None = None,
    ) -> None:
        self.model = model
        self.prompt = prompt
        self.system_instruction = system_instruction
        self.mode = mode
        self.rag_enabled = rag_enabled
        self.sources = sources
        self.direct_reply = direct_reply


def _resolve_answer_mode(
    *,
    mode_override: AnswerMode | None,
    rag_override: bool | None,
    conv_row: sqlite3.Row,
) -> AnswerMode:
    if mode_override is not None:
        return mode_override
    if rag_override is not None:
        return "document_rag" if rag_override else "general"
    stored = conv_row["answer_mode"] if "answer_mode" in conv_row.keys() else None
    if stored in ("general", "document_rag", "hybrid"):
        return stored
    return "hybrid" if conv_row["rag_enabled"] else "general"


def _to_citation_sources(retrieved: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "chunk_id": item["chunk_id"],
            "document_id": item["document_id"],
            "filename": item["filename"],
            "file_ext": item["file_ext"],
            "chunk_index": item["chunk_index"],
            "page_number": item["page_number"],
            "section_label": item["section_label"],
            "snippet": item["snippet"],
            "score": item["score"],
        }
        for item in retrieved
    ]


def _prepare_turn_context(
    conn: sqlite3.Connection,
    *,
    conv_row: sqlite3.Row,
    user_text: str,
    mode_override: AnswerMode | None,
    rag_override: bool | None,
    model_override: str | None,
    top_k_override: int | None,
) -> PreparedTurn:
    """Prepare distinct processing paths for general, document_rag, and hybrid modes."""
    ws = _require_workspace(conn, conv_row["workspace_id"])
    settings = get_all_settings(conn)
    model = _validate_model(model_override, fallback=conv_row["model"] or settings["default_model"])
    mode = _resolve_answer_mode(
        mode_override=mode_override, rag_override=rag_override, conv_row=conv_row
    )
    rag_enabled = mode != "general"
    top_k = top_k_override or ws["top_k"] or settings["rag_top_k"]
    response_style = settings.get("response_style", "balanced")

    # MODE 1: GENERAL AI — bypass RAG retrieval completely
    if mode == "general":
        sys_inst = build_general_instruction(
            workspace_name=ws["name"],
            response_style=response_style,
            workspace_system_prompt=ws["system_prompt"],
        )
        return PreparedTurn(
            model=model,
            prompt=user_text,
            system_instruction=sys_inst,
            mode=mode,
            rag_enabled=False,
            sources=[],
        )

    indexed_doc_count = conn.execute(
        "SELECT COUNT(*) FROM documents WHERE workspace_id = ? AND status = 'indexed'",
        (ws["id"],),
    ).fetchone()[0]

    # MODE 2: DOCUMENT RAG — strict document grounding; friendly upload prompt if 0 docs
    if mode == "document_rag":
        if indexed_doc_count == 0:
            friendly = (
                f"No documents are currently uploaded in the **{ws['name']}** workspace.\n\n"
                "Please upload PDF, DOCX, TXT, or MD files in the **Knowledge Base** "
                "(or use **Attach Document** below) to ask document-grounded questions, "
                "or switch to **General AI** or **Hybrid AI** mode."
            )
            return PreparedTurn(
                model=model,
                prompt=user_text,
                system_instruction=None,
                mode=mode,
                rag_enabled=True,
                sources=[],
                direct_reply=friendly,
            )

        retrieved = retrieve_relevant_chunks(
            conn,
            workspace_id=ws["id"],
            query=user_text,
            top_k=top_k,
        )
        sources = _to_citation_sources(retrieved)
        prompt, sys_inst = build_rag_prompt_and_instruction(
            question=user_text,
            retrieved_chunks=retrieved,
            workspace_name=ws["name"],
            response_style=response_style,
            workspace_system_prompt=ws["system_prompt"],
        )
        return PreparedTurn(
            model=model,
            prompt=prompt,
            system_instruction=sys_inst,
            mode=mode,
            rag_enabled=True,
            sources=sources,
        )

    # MODE 3: HYBRID AI — retrieve workspace docs if present, supplement with Gemini general knowledge
    retrieved: list[dict[str, Any]] = []
    if indexed_doc_count > 0:
        retrieved = retrieve_relevant_chunks(
            conn,
            workspace_id=ws["id"],
            query=user_text,
            top_k=top_k,
        )
    sources = _to_citation_sources(retrieved)
    prompt, sys_inst = build_hybrid_prompt_and_instruction(
        question=user_text,
        retrieved_chunks=retrieved,
        workspace_name=ws["name"],
        indexed_doc_count=indexed_doc_count,
        response_style=response_style,
        workspace_system_prompt=ws["system_prompt"],
    )
    return PreparedTurn(
        model=model,
        prompt=prompt,
        system_instruction=sys_inst,
        mode=mode,
        rag_enabled=True,
        sources=sources,
    )


def _execute_non_streaming_turn(
    *,
    conv_id: str,
    user_msg_id: str,
    prev_interaction_id: str | None,
    prepared: PreparedTurn,
) -> dict[str, Any]:
    assistant_msg_id = new_id()
    now = utc_now()
    try:
        if prepared.direct_reply is not None:
            reply_text = prepared.direct_reply
            new_interaction_id = prev_interaction_id
        else:
            result = create_interaction(
                prompt=prepared.prompt,
                model=prepared.model,
                previous_interaction_id=prev_interaction_id,
                system_instruction=prepared.system_instruction,
            )
            reply_text = result.text
            new_interaction_id = result.interaction_id

        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO messages (
                    id, conversation_id, role, content, sources_json, interaction_id, status, error_message, created_at
                ) VALUES (?, ?, 'assistant', ?, ?, ?, 'completed', NULL, ?)
                """,
                (
                    assistant_msg_id,
                    conv_id,
                    reply_text,
                    json.dumps(prepared.sources),
                    new_interaction_id,
                    now,
                ),
            )
            conn.execute(
                """
                UPDATE conversations
                SET previous_interaction_id = ?, model = ?, rag_enabled = ?, answer_mode = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    new_interaction_id or prev_interaction_id,
                    prepared.model,
                    1 if prepared.rag_enabled else 0,
                    prepared.mode,
                    now,
                    conv_id,
                ),
            )
            conv_row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
            user_row = conn.execute("SELECT * FROM messages WHERE id = ?", (user_msg_id,)).fetchone()
            ai_row = conn.execute("SELECT * FROM messages WHERE id = ?", (assistant_msg_id,)).fetchone()
            return {
                "conversation": _serialize_conversation(conv_row, conn),
                "user_message": _serialize_message(user_row),
                "assistant_message": _serialize_message(ai_row),
            }
    except GeminiServiceError as exc:
        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO messages (
                    id, conversation_id, role, content, sources_json, interaction_id, status, error_message, created_at
                ) VALUES (?, ?, 'assistant', ?, ?, NULL, 'error', ?, ?)
                """,
                (assistant_msg_id, conv_id, "", json.dumps(prepared.sources), exc.message, now),
            )
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


def _stream_turn_generator(
    *,
    request: Request,
    conv_id: str,
    user_msg: dict[str, Any],
    prev_interaction_id: str | None,
    prepared: PreparedTurn,
) -> AsyncIterator[str]:
    async def event_gen() -> AsyncIterator[str]:
        assistant_msg_id = new_id()
        now = utc_now()
        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO messages (
                    id, conversation_id, role, content, sources_json, interaction_id, status, error_message, created_at
                ) VALUES (?, ?, 'assistant', '', ?, NULL, 'streaming', NULL, ?)
                """,
                (assistant_msg_id, conv_id, json.dumps(prepared.sources), now),
            )
            conn.execute(
                "UPDATE conversations SET model = ?, rag_enabled = ?, answer_mode = ?, updated_at = ? WHERE id = ?",
                (prepared.model, 1 if prepared.rag_enabled else 0, prepared.mode, now, conv_id),
            )
            conv_row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
            conv_data = _serialize_conversation(conv_row, conn)

        yield _sse_event(
            {
                "type": "start",
                "conversation": conv_data,
                "user_message": user_msg,
                "assistant_message_id": assistant_msg_id,
                "sources": prepared.sources,
            }
        )

        if prepared.direct_reply is not None:
            with get_conn() as conn:
                conn.execute(
                    """
                    UPDATE messages
                    SET content = ?, interaction_id = ?, status = 'completed', error_message = NULL
                    WHERE id = ?
                    """,
                    (prepared.direct_reply, prev_interaction_id, assistant_msg_id),
                )
                ai_row = conn.execute("SELECT * FROM messages WHERE id = ?", (assistant_msg_id,)).fetchone()
                conv_row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
                ai_data = _serialize_message(ai_row)
                conv_data = _serialize_conversation(conv_row, conn)
            yield _sse_event({"type": "delta", "delta": prepared.direct_reply})
            yield _sse_event(
                {
                    "type": "done",
                    "conversation": conv_data,
                    "assistant_message": ai_data,
                }
            )
            return

        accumulated: list[str] = []
        new_interaction_id: str | None = None
        was_stopped = False

        try:
            for chunk in stream_interaction(
                prompt=prepared.prompt,
                model=prepared.model,
                previous_interaction_id=prev_interaction_id,
                system_instruction=prepared.system_instruction,
            ):
                if await request.is_disconnected():
                    was_stopped = True
                    break

                if chunk.interaction_id:
                    new_interaction_id = chunk.interaction_id

                if chunk.event_type == "delta" and chunk.text_delta:
                    accumulated.append(chunk.text_delta)
                    yield _sse_event({"type": "delta", "delta": chunk.text_delta})
                elif chunk.event_type == "completed":
                    if chunk.full_text and not accumulated:
                        accumulated.append(chunk.full_text)
                        yield _sse_event({"type": "delta", "delta": chunk.full_text})

            final_text = "".join(accumulated)
            status = "stopped" if was_stopped else "completed"
            with get_conn() as conn:
                conn.execute(
                    """
                    UPDATE messages
                    SET content = ?, interaction_id = ?, status = ?, error_message = NULL
                    WHERE id = ?
                    """,
                    (final_text, new_interaction_id, status, assistant_msg_id),
                )
                if not was_stopped and new_interaction_id:
                    conn.execute(
                        "UPDATE conversations SET previous_interaction_id = ?, updated_at = ? WHERE id = ?",
                        (new_interaction_id, utc_now(), conv_id),
                    )
                ai_row = conn.execute("SELECT * FROM messages WHERE id = ?", (assistant_msg_id,)).fetchone()
                conv_row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
                ai_data = _serialize_message(ai_row)
                conv_data = _serialize_conversation(conv_row, conn)

            if not was_stopped:
                yield _sse_event(
                    {
                        "type": "done",
                        "conversation": conv_data,
                        "assistant_message": ai_data,
                    }
                )
        except GeminiServiceError as exc:
            partial = "".join(accumulated)
            with get_conn() as conn:
                conn.execute(
                    "UPDATE messages SET content = ?, status = 'error', error_message = ? WHERE id = ?",
                    (partial, exc.message, assistant_msg_id),
                )
            yield _sse_event(
                {
                    "type": "error",
                    "error": exc.message,
                    "retryable": exc.retryable,
                    "status_code": exc.status_code,
                    "assistant_message_id": assistant_msg_id,
                }
            )
        except Exception as exc:
            partial = "".join(accumulated)
            err_msg = str(exc) or "Unexpected streaming error."
            with get_conn() as conn:
                conn.execute(
                    "UPDATE messages SET content = ?, status = 'error', error_message = ? WHERE id = ?",
                    (partial, err_msg, assistant_msg_id),
                )
            yield _sse_event(
                {
                    "type": "error",
                    "error": err_msg,
                    "retryable": True,
                    "assistant_message_id": assistant_msg_id,
                }
            )

    return event_gen()


@app.post("/api/conversations/{conv_id}/messages")
async def send_chat_message(
    conv_id: str,
    body: ChatMessageCreate,
    request: Request,
) -> Any:
    user_text = body.content.strip()
    if not user_text:
        raise HTTPException(status_code=400, detail="Message content cannot be empty.")

    with get_conn() as conn:
        conv = _require_conversation(conn, conv_id)
        existing_count = conn.execute(
            "SELECT COUNT(*) FROM messages WHERE conversation_id = ?", (conv_id,)
        ).fetchone()[0]

        user_msg_id = new_id()
        now = utc_now()
        conn.execute(
            """
            INSERT INTO messages (
                id, conversation_id, role, content, sources_json, interaction_id, status, error_message, created_at
            ) VALUES (?, ?, 'user', ?, '[]', NULL, 'completed', NULL, ?)
            """,
            (user_msg_id, conv_id, user_text, now),
        )
        if existing_count == 0 and conv["title"] in ("New Conversation", "Untitled Conversation"):
            conn.execute(
                "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
                (_auto_title_from_text(user_text), now, conv_id),
            )
            conv = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()

        user_msg_dict = _serialize_message(
            conn.execute("SELECT * FROM messages WHERE id = ?", (user_msg_id,)).fetchone()
        )
        prev_interaction_id = conv["previous_interaction_id"]
        try:
            prepared = _prepare_turn_context(
                conn,
                conv_row=conv,
                user_text=user_text,
                mode_override=body.mode,
                rag_override=body.rag_enabled,
                model_override=body.model,
                top_k_override=body.top_k,
            )
        except GeminiServiceError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    if not body.stream:
        return _execute_non_streaming_turn(
            conv_id=conv_id,
            user_msg_id=user_msg_id,
            prev_interaction_id=prev_interaction_id,
            prepared=prepared,
        )

    return StreamingResponse(
        _stream_turn_generator(
            request=request,
            conv_id=conv_id,
            user_msg=user_msg_dict,
            prev_interaction_id=prev_interaction_id,
            prepared=prepared,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.patch("/api/conversations/{conv_id}/messages/{msg_id}")
async def edit_user_message_and_reask(
    conv_id: str,
    msg_id: str,
    body: ChatMessageEdit,
    request: Request,
) -> Any:
    new_text = body.content.strip()
    if not new_text:
        raise HTTPException(status_code=400, detail="Edited message cannot be empty.")

    with get_conn() as conn:
        conv = _require_conversation(conn, conv_id)
        msgs = conn.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
            (conv_id,),
        ).fetchall()

        target_idx = next((i for i, m in enumerate(msgs) if m["id"] == msg_id), None)
        if target_idx is None:
            raise HTTPException(status_code=404, detail="Message not found.")
        if msgs[target_idx]["role"] != "user":
            raise HTTPException(status_code=400, detail="Only user messages can be edited.")

        # Roll back conversation memory to the assistant turn immediately preceding target_idx
        prior_interaction_id: str | None = None
        for prior in reversed(msgs[:target_idx]):
            if prior["role"] == "assistant" and prior["interaction_id"]:
                prior_interaction_id = prior["interaction_id"]
                break

        # Delete all messages after target_idx
        after_ids = [m["id"] for m in msgs[target_idx + 1 :]]
        if after_ids:
            placeholders = ",".join("?" for _ in after_ids)
            conn.execute(f"DELETE FROM messages WHERE id IN ({placeholders})", after_ids)

        conn.execute("UPDATE messages SET content = ? WHERE id = ?", (new_text, msg_id))
        conn.execute(
            "UPDATE conversations SET previous_interaction_id = ?, updated_at = ? WHERE id = ?",
            (prior_interaction_id, utc_now(), conv_id),
        )
        conv = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
        user_msg_dict = _serialize_message(
            conn.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone()
        )
        try:
            prepared = _prepare_turn_context(
                conn,
                conv_row=conv,
                user_text=new_text,
                mode_override=body.mode,
                rag_override=body.rag_enabled,
                model_override=body.model,
                top_k_override=None,
            )
        except GeminiServiceError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    if not body.stream:
        return _execute_non_streaming_turn(
            conv_id=conv_id,
            user_msg_id=msg_id,
            prev_interaction_id=prior_interaction_id,
            prepared=prepared,
        )

    return StreamingResponse(
        _stream_turn_generator(
            request=request,
            conv_id=conv_id,
            user_msg=user_msg_dict,
            prev_interaction_id=prior_interaction_id,
            prepared=prepared,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/conversations/{conv_id}/regenerate")
async def regenerate_last_response(
    conv_id: str,
    body: RegenerateRequest,
    request: Request,
) -> Any:
    with get_conn() as conn:
        conv = _require_conversation(conn, conv_id)
        msgs = conn.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
            (conv_id,),
        ).fetchall()
        if not msgs:
            raise HTTPException(status_code=400, detail="Conversation has no messages to regenerate.")

        last_user_idx = next((i for i in range(len(msgs) - 1, -1, -1) if msgs[i]["role"] == "user"), None)
        if last_user_idx is None:
            raise HTTPException(status_code=400, detail="No user message found to regenerate from.")

        prior_interaction_id: str | None = None
        for prior in reversed(msgs[:last_user_idx]):
            if prior["role"] == "assistant" and prior["interaction_id"]:
                prior_interaction_id = prior["interaction_id"]
                break

        after_ids = [m["id"] for m in msgs[last_user_idx + 1 :]]
        if after_ids:
            placeholders = ",".join("?" for _ in after_ids)
            conn.execute(f"DELETE FROM messages WHERE id IN ({placeholders})", after_ids)

        conn.execute(
            "UPDATE conversations SET previous_interaction_id = ?, updated_at = ? WHERE id = ?",
            (prior_interaction_id, utc_now(), conv_id),
        )
        conv = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
        user_msg_dict = _serialize_message(msgs[last_user_idx])
        user_text = user_msg_dict["content"]

        try:
            prepared = _prepare_turn_context(
                conn,
                conv_row=conv,
                user_text=user_text,
                mode_override=body.mode,
                rag_override=body.rag_enabled,
                model_override=body.model,
                top_k_override=None,
            )
        except GeminiServiceError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    if not body.stream:
        return _execute_non_streaming_turn(
            conv_id=conv_id,
            user_msg_id=user_msg_dict["id"],
            prev_interaction_id=prior_interaction_id,
            prepared=prepared,
        )

    return StreamingResponse(
        _stream_turn_generator(
            request=request,
            conv_id=conv_id,
            user_msg=user_msg_dict,
            prev_interaction_id=prior_interaction_id,
            prepared=prepared,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/conversations/{conv_id}/messages/{msg_id}/stop")
def mark_message_stopped(conv_id: str, msg_id: str, body: StopMessageRequest) -> dict[str, Any]:
    with get_conn() as conn:
        _require_conversation(conn, conv_id)
        row = conn.execute(
            "SELECT * FROM messages WHERE id = ? AND conversation_id = ?", (msg_id, conv_id)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Message not found.")
        content = body.partial_content if body.partial_content else row["content"]
        conn.execute(
            "UPDATE messages SET content = ?, status = 'stopped' WHERE id = ?",
            (content, msg_id),
        )
        updated = conn.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone()
        return {"message": _serialize_message(updated)}


# ---------------------------------------------------------------------------
# PDF Export
# ---------------------------------------------------------------------------


@app.get("/api/conversations/{conv_id}/export/pdf")
def export_conversation_pdf(conv_id: str) -> Response:
    with get_conn() as conn:
        conv = _require_conversation(conn, conv_id)
        ws = _require_workspace(conn, conv["workspace_id"])
        msgs = conn.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
            (conv_id,),
        ).fetchall()
        pdf_bytes = build_conversation_pdf(
            conversation=dict(conv),
            workspace_name=ws["name"],
            messages=[_serialize_message(m) for m in msgs],
        )

    safe_title = "".join(c if c.isalnum() or c in " _-" else "_" for c in conv["title"]).strip() or "conversation"
    filename = f"CogniRAG_{safe_title[:48]}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ---------------------------------------------------------------------------
# Study Mode
# ---------------------------------------------------------------------------


@app.get("/api/workspaces/{workspace_id}/study")
def list_study_items(workspace_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        rows = conn.execute(
            "SELECT * FROM study_items WHERE workspace_id = ? ORDER BY created_at DESC",
            (workspace_id,),
        ).fetchall()
        return {"items": [serialize_study_row(r) for r in rows]}


@app.post("/api/workspaces/{workspace_id}/study/generate", status_code=201)
def api_generate_study_item(workspace_id: str, body: StudyGenerateRequest) -> dict[str, Any]:
    with get_conn() as conn:
        _require_workspace(conn, workspace_id)
        settings = get_all_settings(conn)
        model = _validate_model(body.model, fallback=settings["default_model"])
        try:
            item = generate_study_item(
                conn,
                workspace_id=workspace_id,
                item_type=body.item_type,
                document_ids=body.document_ids,
                count=body.count,
                topic=body.topic,
                model=model,
            )
            return {"item": item}
        except StudyGenerationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except GeminiServiceError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@app.patch("/api/study/{item_id}/progress")
def api_update_study_progress(item_id: str, body: StudyProgressUpdate) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM study_items WHERE id = ?", (item_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Study item not found.")
        conn.execute(
            "UPDATE study_items SET progress_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(body.progress), utc_now(), item_id),
        )
        updated = conn.execute("SELECT * FROM study_items WHERE id = ?", (item_id,)).fetchone()
        return {"item": serialize_study_row(updated)}


@app.delete("/api/study/{item_id}")
def api_delete_study_item(item_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT id FROM study_items WHERE id = ?", (item_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Study item not found.")
        conn.execute("DELETE FROM study_items WHERE id = ?", (item_id,))
    return {"deleted": True, "item_id": item_id}


# ---------------------------------------------------------------------------
# Optional Static Frontend Serving (when frontend/dist exists)
# ---------------------------------------------------------------------------

FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"
if FRONTEND_DIST.exists() and (FRONTEND_DIST / "index.html").exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
