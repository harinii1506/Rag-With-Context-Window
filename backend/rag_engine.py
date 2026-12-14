"""Complete RAG ingestion, FAISS + NumPy persistent vector search, and grounded prompt construction."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from docx import Document as DocxDocument
from pypdf import PdfReader

try:
    import faiss  # type: ignore

    FAISS_AVAILABLE = True
except Exception:
    faiss = None
    FAISS_AVAILABLE = False

from backend.config import (
    ALLOWED_EXTENSIONS,
    DEFAULT_CHUNK_OVERLAP,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_TOP_K,
    MAX_UPLOAD_SIZE_BYTES,
    MIN_SIMILARITY_SCORE,
    UPLOADS_DIR,
    VECTORS_DIR,
)
from backend.database import new_id, utc_now
from backend.gemini_client import embed_texts


class DocumentValidationError(Exception):
    """Raised when an uploaded document fails validation or extraction."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass
class ExtractedSegment:
    """Raw extracted text unit preserving PDF page numbers or TXT/MD/DOCX section labels."""

    text: str
    page_number: int | None
    section_label: str


@dataclass
class TextChunk:
    """Chunked segment ready for embedding and SQLite storage."""

    chunk_index: int
    page_number: int | None
    section_label: str
    content: str


def sanitize_filename(raw_name: str) -> str:
    """Strip path traversal components and unsafe characters from an uploaded filename."""
    base = Path(raw_name or "document").name
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "_", base).strip(" .")
    return cleaned or "document.txt"


def compute_sha256(data: bytes) -> str:
    """Compute SHA-256 hex digest of raw file bytes."""
    return hashlib.sha256(data).hexdigest()


def validate_upload_bytes(filename: str, data: bytes) -> tuple[str, str]:
    """Validate filename extension and payload size before saving or processing."""
    safe_name = sanitize_filename(filename)
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise DocumentValidationError(
            f"Unsupported file type '{ext or 'unknown'}'. Allowed: PDF, DOCX, TXT, MD.",
            status_code=400,
        )
    if not data:
        raise DocumentValidationError(f"File '{safe_name}' is empty.", status_code=400)
    if len(data) > MAX_UPLOAD_SIZE_BYTES:
        mb = MAX_UPLOAD_SIZE_BYTES // (1024 * 1024)
        raise DocumentValidationError(
            f"File '{safe_name}' exceeds the {mb} MB upload limit.",
            status_code=413,
        )
    return safe_name, ext


def _normalize_whitespace(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_segments(file_path: Path, ext: str) -> tuple[list[ExtractedSegment], int]:
    """Extract text segments while preserving PDF page numbers or TXT/MD/DOCX sections."""
    if ext == ".pdf":
        try:
            reader = PdfReader(str(file_path))
        except Exception as exc:
            raise DocumentValidationError(f"Unable to read PDF file: {exc}", status_code=422) from exc

        if reader.is_encrypted:
            try:
                res = reader.decrypt("")
                if res == 0:
                    raise DocumentValidationError(
                        "PDF is password-protected and cannot be indexed.", status_code=422
                    )
            except DocumentValidationError:
                raise
            except Exception as exc:
                raise DocumentValidationError(
                    f"Encrypted PDF could not be unlocked: {exc}", status_code=422
                ) from exc

        segments: list[ExtractedSegment] = []
        total_pages = len(reader.pages)
        for idx, page in enumerate(reader.pages, start=1):
            try:
                raw_text = page.extract_text() or ""
            except Exception:
                raw_text = ""
            cleaned = _normalize_whitespace(raw_text)
            if cleaned:
                segments.append(
                    ExtractedSegment(
                        text=cleaned,
                        page_number=idx,
                        section_label=f"Page {idx}",
                    )
                )

        if not segments:
            raise DocumentValidationError(
                "No extractable text found in PDF (it may be scanned/image-only).",
                status_code=422,
            )
        return segments, total_pages

    if ext == ".docx":
        try:
            doc = DocxDocument(str(file_path))
        except Exception as exc:
            raise DocumentValidationError(f"Unable to read DOCX file: {exc}", status_code=422) from exc

        segments = []
        current_heading = "Document Body"
        buffer: list[str] = []

        def flush_buffer() -> None:
            joined = _normalize_whitespace("\n".join(buffer))
            if joined:
                segments.append(
                    ExtractedSegment(
                        text=joined,
                        page_number=None,
                        section_label=current_heading,
                    )
                )
            buffer.clear()

        for para in doc.paragraphs:
            txt = para.text.strip()
            if not txt:
                continue
            style_name = (para.style.name or "").lower() if para.style else ""
            if "heading" in style_name or "title" in style_name:
                flush_buffer()
                current_heading = txt[:80]
                buffer.append(txt)
            else:
                buffer.append(txt)

        for table in doc.tables:
            row_lines: list[str] = []
            for row in table.rows:
                cells = [c.text.strip() for c in row.cells if c.text.strip()]
                if cells:
                    row_lines.append(" | ".join(cells))
            if row_lines:
                buffer.append("\n".join(row_lines))

        flush_buffer()
        if not segments:
            raise DocumentValidationError("No extractable text found in DOCX file.", status_code=422)
        return segments, 0

    # .txt or .md
    raw_bytes = file_path.read_bytes()
    decoded: str | None = None
    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            decoded = raw_bytes.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if decoded is None:
        raise DocumentValidationError("Unable to decode text file encoding.", status_code=422)

    normalized = _normalize_whitespace(decoded)
    if not normalized:
        raise DocumentValidationError("Text document contains no readable content.", status_code=422)

    lines = normalized.split("\n")
    segments = []
    current_section = "Introduction" if ext == ".md" else "Lines 1+"
    buf: list[str] = []
    section_start_line = 1

    for line_no, line in enumerate(lines, start=1):
        heading_match = re.match(r"^(#{1,4})\s+(.+)$", line.strip()) if ext == ".md" else None
        if heading_match:
            body = _normalize_whitespace("\n".join(buf))
            if body:
                segments.append(
                    ExtractedSegment(
                        text=body,
                        page_number=None,
                        section_label=current_section,
                    )
                )
                buf.clear()
            current_section = heading_match.group(2).strip()[:80]
            section_start_line = line_no
            buf.append(line)
        else:
            buf.append(line)
            if ext == ".txt" and len("\n".join(buf)) >= 1800:
                body = _normalize_whitespace("\n".join(buf))
                if body:
                    segments.append(
                        ExtractedSegment(
                            text=body,
                            page_number=None,
                            section_label=f"Lines {section_start_line}-{line_no}",
                        )
                    )
                buf.clear()
                section_start_line = line_no + 1

    tail = _normalize_whitespace("\n".join(buf))
    if tail:
        label = (
            current_section
            if ext == ".md"
            else f"Lines {section_start_line}-{len(lines)}"
        )
        segments.append(
            ExtractedSegment(
                text=tail,
                page_number=None,
                section_label=label,
            )
        )

    return segments, 0


def split_segments_into_chunks(
    segments: list[ExtractedSegment],
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    chunk_overlap: int = DEFAULT_CHUNK_OVERLAP,
) -> list[TextChunk]:
    """Split extracted segments into overlapping chunks while preserving page/section metadata."""
    chunk_size = max(250, min(int(chunk_size), 4000))
    chunk_overlap = max(0, min(int(chunk_overlap), chunk_size // 2))
    step = max(100, chunk_size - chunk_overlap)

    chunks: list[TextChunk] = []
    chunk_idx = 0

    for seg in segments:
        text = seg.text
        if len(text) <= chunk_size:
            chunks.append(
                TextChunk(
                    chunk_index=chunk_idx,
                    page_number=seg.page_number,
                    section_label=seg.section_label,
                    content=text,
                )
            )
            chunk_idx += 1
            continue

        start = 0
        text_len = len(text)
        while start < text_len:
            end = min(text_len, start + chunk_size)
            if end < text_len:
                # Prefer breaking on paragraph or sentence boundary near the end
                window_start = start + int(chunk_size * 0.55)
                para_break = text.rfind("\n\n", window_start, end)
                line_break = text.rfind("\n", window_start, end)
                sent_break = max(
                    text.rfind(". ", window_start, end),
                    text.rfind("? ", window_start, end),
                    text.rfind("! ", window_start, end),
                )
                space_break = text.rfind(" ", window_start, end)
                if para_break != -1:
                    end = para_break
                elif sent_break != -1:
                    end = sent_break + 1
                elif line_break != -1:
                    end = line_break
                elif space_break != -1:
                    end = space_break

            piece = text[start:end].strip()
            if piece:
                chunks.append(
                    TextChunk(
                        chunk_index=chunk_idx,
                        page_number=seg.page_number,
                        section_label=seg.section_label,
                        content=piece,
                    )
                )
                chunk_idx += 1

            if end >= text_len:
                break
            next_start = max(start + 100, end - chunk_overlap)
            if next_start <= start:
                next_start = start + step
            start = next_start

    return chunks


def _workspace_vector_dir(workspace_id: str) -> Path:
    path = VECTORS_DIR / workspace_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def _normalize_matrix(mat: np.ndarray) -> np.ndarray:
    if mat.size == 0:
        return mat.astype(np.float32)
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return (mat / norms).astype(np.float32)


def _save_workspace_vectors(workspace_id: str, chunk_ids: list[str], vectors: np.ndarray) -> str:
    """Persist workspace vectors in NumPy + FAISS IndexFlatIP files."""
    vec_dir = _workspace_vector_dir(workspace_id)
    ids_path = vec_dir / "chunk_ids.json"
    npy_path = vec_dir / "vectors.npy"
    faiss_path = vec_dir / "index.faiss"

    if len(chunk_ids) == 0 or vectors.size == 0:
        for p in (ids_path, npy_path, faiss_path):
            if p.exists():
                p.unlink()
        return "empty"

    normed = _normalize_matrix(vectors)
    ids_path.write_text(json.dumps(chunk_ids), encoding="utf-8")
    np.save(str(npy_path), normed)

    if FAISS_AVAILABLE and faiss is not None:
        dim = normed.shape[1]
        index = faiss.IndexFlatIP(dim)
        index.add(normed)
        faiss.write_index(index, str(faiss_path))
        return "faiss"
    return "numpy"


def _load_workspace_vectors(workspace_id: str) -> tuple[list[str], np.ndarray | None, Any]:
    """Load persisted chunk IDs, NumPy vectors, and optional FAISS index for a workspace."""
    vec_dir = VECTORS_DIR / workspace_id
    ids_path = vec_dir / "chunk_ids.json"
    npy_path = vec_dir / "vectors.npy"
    faiss_path = vec_dir / "index.faiss"

    if not ids_path.exists() or not npy_path.exists():
        return [], None, None

    chunk_ids: list[str] = json.loads(ids_path.read_text(encoding="utf-8"))
    vectors = np.load(str(npy_path)).astype(np.float32)

    faiss_index = None
    if FAISS_AVAILABLE and faiss is not None and faiss_path.exists():
        try:
            faiss_index = faiss.read_index(str(faiss_path))
        except Exception:
            faiss_index = None

    return chunk_ids, vectors, faiss_index


def append_workspace_vectors(workspace_id: str, new_chunk_ids: list[str], new_vectors: list[list[float]]) -> str:
    """Append newly embedded chunks to a workspace's persistent vector store."""
    existing_ids, existing_vecs, _ = _load_workspace_vectors(workspace_id)
    new_arr = _normalize_matrix(np.asarray(new_vectors, dtype=np.float32))
    if existing_vecs is not None and existing_vecs.size > 0:
        combined_ids = existing_ids + new_chunk_ids
        combined_vecs = np.vstack([existing_vecs, new_arr])
    else:
        combined_ids = new_chunk_ids
        combined_vecs = new_arr
    return _save_workspace_vectors(workspace_id, combined_ids, combined_vecs)


def remove_document_vectors(workspace_id: str, removed_chunk_ids: set[str]) -> str:
    """Remove a deleted/re-indexed document's vectors while preserving all other chunks."""
    if not removed_chunk_ids:
        return "unchanged"
    existing_ids, existing_vecs, _ = _load_workspace_vectors(workspace_id)
    if existing_vecs is None or not existing_ids:
        return "empty"

    keep_indices = [i for i, cid in enumerate(existing_ids) if cid not in removed_chunk_ids]
    if not keep_indices:
        return _save_workspace_vectors(workspace_id, [], np.empty((0, 0), dtype=np.float32))

    kept_ids = [existing_ids[i] for i in keep_indices]
    kept_vecs = existing_vecs[keep_indices]
    return _save_workspace_vectors(workspace_id, kept_ids, kept_vecs)


def delete_workspace_storage(workspace_id: str) -> None:
    """Delete all uploaded files and vector indexes belonging to a workspace."""
    for base in (UPLOADS_DIR, VECTORS_DIR):
        target = base / workspace_id
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)


def clear_workspace_storage(workspace_id: str) -> None:
    """Clear uploaded files and vector indexes for a workspace while keeping directories intact."""
    delete_workspace_storage(workspace_id)
    (UPLOADS_DIR / workspace_id).mkdir(parents=True, exist_ok=True)
    (VECTORS_DIR / workspace_id).mkdir(parents=True, exist_ok=True)


def ingest_document(
    conn: sqlite3.Connection,
    *,
    workspace_id: str,
    filename: str,
    file_bytes: bytes,
    chunk_size: int,
    chunk_overlap: int,
) -> dict[str, Any]:
    """Validate, deduplicate, extract, chunk, embed, and persist a document into SQLite + FAISS/NumPy."""
    safe_name, ext = validate_upload_bytes(filename, file_bytes)
    file_hash = compute_sha256(file_bytes)

    dup = conn.execute(
        "SELECT id, filename, status FROM documents WHERE workspace_id = ? AND file_hash = ?",
        (workspace_id, file_hash),
    ).fetchone()
    if dup is not None:
        raise DocumentValidationError(
            f"Duplicate document: '{safe_name}' matches already-indexed file '{dup['filename']}'.",
            status_code=409,
        )

    doc_id = new_id()
    ws_upload_dir = UPLOADS_DIR / workspace_id
    ws_upload_dir.mkdir(parents=True, exist_ok=True)
    stored_path = ws_upload_dir / f"{doc_id}_{safe_name}"
    stored_path.write_bytes(file_bytes)

    now = utc_now()
    conn.execute(
        """
        INSERT INTO documents (
            id, workspace_id, filename, file_ext, file_size, file_hash,
            stored_path, status, chunk_count, page_count, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', 0, 0, NULL, ?, ?)
        """,
        (doc_id, workspace_id, safe_name, ext, len(file_bytes), file_hash, str(stored_path), now, now),
    )

    try:
        segments, page_count = extract_segments(stored_path, ext)
        chunks = split_segments_into_chunks(
            segments, chunk_size=chunk_size, chunk_overlap=chunk_overlap
        )
        if not chunks:
            raise DocumentValidationError(
                f"Document '{safe_name}' produced 0 text chunks.", status_code=422
            )

        vectors = embed_texts([c.content for c in chunks])
        if len(vectors) != len(chunks):
            raise RuntimeError("Embedding count mismatch.")

        chunk_ids: list[str] = []
        for idx, chunk in enumerate(chunks):
            cid = new_id()
            chunk_ids.append(cid)
            conn.execute(
                """
                INSERT INTO chunks (
                    id, document_id, workspace_id, chunk_index,
                    page_number, section_label, content, char_count, vector_index
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    doc_id,
                    workspace_id,
                    chunk.chunk_index,
                    chunk.page_number,
                    chunk.section_label,
                    chunk.content,
                    len(chunk.content),
                    idx,
                ),
            )

        backend_used = append_workspace_vectors(workspace_id, chunk_ids, vectors)
        conn.execute(
            """
            UPDATE documents
            SET status = 'indexed', chunk_count = ?, page_count = ?, error_message = NULL, updated_at = ?
            WHERE id = ?
            """,
            (len(chunks), page_count, utc_now(), doc_id),
        )
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        doc_dict = dict(row)
        doc_dict["vector_backend"] = backend_used
        return doc_dict

    except Exception as exc:
        err_msg = getattr(exc, "message", None) or str(exc)
        conn.execute(
            """
            UPDATE documents
            SET status = 'error', error_message = ?, updated_at = ?
            WHERE id = ?
            """,
            (err_msg, utc_now(), doc_id),
        )
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        return dict(row)


def reindex_document(
    conn: sqlite3.Connection,
    *,
    workspace_id: str,
    doc_id: str,
    chunk_size: int,
    chunk_overlap: int,
) -> dict[str, Any]:
    """Re-extract, re-chunk, and re-embed an existing stored document."""
    doc = conn.execute(
        "SELECT * FROM documents WHERE id = ? AND workspace_id = ?",
        (doc_id, workspace_id),
    ).fetchone()
    if doc is None:
        raise DocumentValidationError("Document not found in this workspace.", status_code=404)

    stored_path = Path(doc["stored_path"])
    if not stored_path.exists():
        raise DocumentValidationError(
            f"Stored source file for '{doc['filename']}' is missing from disk.",
            status_code=404,
        )

    old_chunk_rows = conn.execute(
        "SELECT id FROM chunks WHERE document_id = ? AND workspace_id = ?",
        (doc_id, workspace_id),
    ).fetchall()
    old_chunk_ids = {r["id"] for r in old_chunk_rows}

    conn.execute("DELETE FROM chunks WHERE document_id = ? AND workspace_id = ?", (doc_id, workspace_id))
    remove_document_vectors(workspace_id, old_chunk_ids)

    try:
        segments, page_count = extract_segments(stored_path, doc["file_ext"])
        chunks = split_segments_into_chunks(
            segments, chunk_size=chunk_size, chunk_overlap=chunk_overlap
        )
        vectors = embed_texts([c.content for c in chunks])

        chunk_ids: list[str] = []
        for idx, chunk in enumerate(chunks):
            cid = new_id()
            chunk_ids.append(cid)
            conn.execute(
                """
                INSERT INTO chunks (
                    id, document_id, workspace_id, chunk_index,
                    page_number, section_label, content, char_count, vector_index
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    doc_id,
                    workspace_id,
                    chunk.chunk_index,
                    chunk.page_number,
                    chunk.section_label,
                    chunk.content,
                    len(chunk.content),
                    idx,
                ),
            )

        append_workspace_vectors(workspace_id, chunk_ids, vectors)
        conn.execute(
            """
            UPDATE documents
            SET status = 'indexed', chunk_count = ?, page_count = ?, error_message = NULL, updated_at = ?
            WHERE id = ?
            """,
            (len(chunks), page_count, utc_now(), doc_id),
        )
    except Exception as exc:
        err_msg = getattr(exc, "message", None) or str(exc)
        conn.execute(
            "UPDATE documents SET status = 'error', error_message = ?, updated_at = ? WHERE id = ?",
            (err_msg, utc_now(), doc_id),
        )

    updated = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return dict(updated)


def retrieve_relevant_chunks(
    conn: sqlite3.Connection,
    *,
    workspace_id: str,
    query: str,
    top_k: int = DEFAULT_TOP_K,
    min_score: float = MIN_SIMILARITY_SCORE,
) -> list[dict[str, Any]]:
    """Embed user query and retrieve top-K relevant workspace-scoped chunks using FAISS or NumPy."""
    if not query.strip():
        return []

    chunk_ids, vectors, faiss_index = _load_workspace_vectors(workspace_id)
    if vectors is None or len(chunk_ids) == 0:
        return []

    query_vecs = embed_texts([query])
    if not query_vecs:
        return []

    q_arr = _normalize_matrix(np.asarray([query_vecs[0]], dtype=np.float32))
    k = max(1, min(int(top_k), len(chunk_ids)))

    ranked_indices: list[tuple[int, float]] = []
    if faiss_index is not None:
        scores, indices = faiss_index.search(q_arr, k)
        for idx, score in zip(indices[0].tolist(), scores[0].tolist()):
            if idx >= 0:
                ranked_indices.append((idx, float(score)))
    else:
        # Exact NumPy cosine similarity fallback
        sims = (vectors @ q_arr[0]).tolist()
        sorted_pairs = sorted(enumerate(sims), key=lambda pair: pair[1], reverse=True)[:k]
        ranked_indices = [(idx, float(score)) for idx, score in sorted_pairs]

    filtered = [(idx, score) for idx, score in ranked_indices if score >= min_score]
    if not filtered:
        return []

    candidate_ids = [chunk_ids[idx] for idx, _ in filtered]
    placeholders = ",".join("?" for _ in candidate_ids)
    rows = conn.execute(
        f"""
        SELECT c.id, c.document_id, c.chunk_index, c.page_number, c.section_label, c.content,
               d.filename, d.file_ext
        FROM chunks c
        JOIN documents d ON d.id = c.document_id
        WHERE c.workspace_id = ? AND d.workspace_id = ? AND d.status = 'indexed' AND c.id IN ({placeholders})
        """,
        (workspace_id, workspace_id, *candidate_ids),
    ).fetchall()

    row_map = {r["id"]: dict(r) for r in rows}
    results: list[dict[str, Any]] = []
    for idx, score in filtered:
        cid = chunk_ids[idx]
        item = row_map.get(cid)
        if not item:
            continue
        snippet = item["content"]
        if len(snippet) > 420:
            snippet = snippet[:417].rstrip() + "..."
        results.append(
            {
                "chunk_id": cid,
                "document_id": item["document_id"],
                "filename": item["filename"],
                "file_ext": item["file_ext"],
                "chunk_index": item["chunk_index"],
                "page_number": item["page_number"],
                "section_label": item["section_label"],
                "snippet": snippet,
                "content": item["content"],
                "score": round(score, 4),
            }
        )
    return results


def _style_hint_text(response_style: str) -> str:
    return {
        "concise": "Be concise and direct while staying accurate.",
        "detailed": "Provide thorough, well-structured explanations with clear headings when helpful.",
        "balanced": "Be clear, structured, and appropriately detailed.",
    }.get(response_style, "Be clear and structured.")


def _format_context_blocks(retrieved_chunks: list[dict[str, Any]]) -> str:
    context_blocks: list[str] = []
    for idx, chunk in enumerate(retrieved_chunks, start=1):
        if chunk["page_number"] is not None:
            loc = f"Page {chunk['page_number']}"
        else:
            loc = f"Section: {chunk['section_label'] or 'Excerpt'}"
        context_blocks.append(
            f"[Source {idx}] File: {chunk['filename']} | {loc}\n{chunk['content']}"
        )
    return "\n\n---\n\n".join(context_blocks)


def build_general_instruction(
    *,
    workspace_name: str,
    response_style: str = "balanced",
    workspace_system_prompt: str = "",
) -> str:
    """Construct system instruction for General AI mode (no document retrieval)."""
    style_hint = _style_hint_text(response_style)
    extra = (
        f"\nWorkspace instructions: {workspace_system_prompt.strip()}"
        if workspace_system_prompt.strip()
        else ""
    )
    return (
        f"You are CogniRAG, a knowledgeable and editorial AI assistant in workspace '{workspace_name}'. "
        "You are operating in General AI mode: answer the user's question directly using your general knowledge "
        "without requiring uploaded documents. Never claim to have read workspace files or invent document citations."
        f" {style_hint}{extra}"
    )


def build_rag_prompt_and_instruction(
    *,
    question: str,
    retrieved_chunks: list[dict[str, Any]],
    workspace_name: str,
    response_style: str = "balanced",
    workspace_system_prompt: str = "",
) -> tuple[str, str]:
    """Construct grounded prompt and system instruction for strict Document RAG mode."""
    style_hint = _style_hint_text(response_style)
    extra = (
        f"\nWorkspace instructions: {workspace_system_prompt.strip()}"
        if workspace_system_prompt.strip()
        else ""
    )

    if not retrieved_chunks:
        system_instruction = (
            f"You are CogniRAG, an AI knowledge assistant for the workspace '{workspace_name}' in strict Document RAG mode. "
            "The user's indexed workspace documents were searched, and NO relevant passages matched the question. "
            "Do NOT answer from general knowledge, do NOT guess, and do NOT invent document content or citations. "
            "Clearly inform the user that the uploaded documents in this workspace do not contain information to answer this question, "
            "and suggest switching to Hybrid AI or General AI mode if they would like a general-knowledge answer."
            f" {style_hint}{extra}"
        )
        return question, system_instruction

    context_text = _format_context_blocks(retrieved_chunks)
    system_instruction = (
        f"You are CogniRAG, an editorial AI knowledge assistant for workspace '{workspace_name}' in strict Document RAG mode. "
        "Answer the user's question STRICTLY using ONLY the provided document excerpts below. "
        "Cite sources inline using the exact filename and page/section shown (for example: [filename.pdf, Page 2] or [notes.md, Section: Topic]). "
        "NEVER use outside general knowledge to fill gaps, and NEVER invent facts, page numbers, filenames, or quotes. "
        "If the excerpts do not contain enough information to answer part or all of the question, clearly state what was not found in the uploaded documents."
        f" {style_hint}{extra}"
    )

    augmented_prompt = (
        f"Retrieved Document Context:\n\n{context_text}\n\n"
        f"User Question: {question}"
    )
    return augmented_prompt, system_instruction


def build_hybrid_prompt_and_instruction(
    *,
    question: str,
    retrieved_chunks: list[dict[str, Any]],
    workspace_name: str,
    indexed_doc_count: int,
    response_style: str = "balanced",
    workspace_system_prompt: str = "",
) -> tuple[str, str]:
    """Construct prompt and system instruction for Hybrid AI mode (workspace docs + general Gemini knowledge)."""
    style_hint = _style_hint_text(response_style)
    extra = (
        f"\nWorkspace instructions: {workspace_system_prompt.strip()}"
        if workspace_system_prompt.strip()
        else ""
    )

    if indexed_doc_count == 0:
        system_instruction = (
            f"You are CogniRAG, an editorial AI assistant for workspace '{workspace_name}' in Hybrid AI mode. "
            "There are currently no uploaded documents in this workspace, so answer the user's question directly and helpfully "
            "using your general knowledge. Do NOT say that documents are missing or refuse to answer, and do NOT fabricate citations."
            f" {style_hint}{extra}"
        )
        return question, system_instruction

    if not retrieved_chunks:
        system_instruction = (
            f"You are CogniRAG, an editorial AI assistant for workspace '{workspace_name}' in Hybrid AI mode. "
            "The workspace documents were searched, and no passages matched this question. "
            "Answer the user's question helpfully using your general knowledge, and briefly note under a clear heading or opening line "
            "that no matching content was found in the workspace documents so this answer uses general knowledge. "
            "NEVER fabricate document names, page numbers, or citations."
            f" {style_hint}{extra}"
        )
        return question, system_instruction

    context_text = _format_context_blocks(retrieved_chunks)
    system_instruction = (
        f"You are CogniRAG, an editorial AI knowledge assistant for workspace '{workspace_name}' in Hybrid AI mode. "
        "First evaluate how well the retrieved workspace document excerpts answer the user's question:\n"
        "1. If the excerpts sufficiently answer the question, answer using them and cite exact filenames and page/section references "
        "(e.g., [filename.pdf, Page 2] or [notes.md, Section: Topic]).\n"
        "2. If the excerpts only partially cover the question, structure your response with two clearly separated sections:\n"
        "   - **Document-Based Information**: Facts directly supported by the excerpts below, with exact inline citations.\n"
        "   - **Additional Explanation (General Knowledge)**: Broader context or missing details clearly labeled as general knowledge.\n"
        "3. If the excerpts do not actually answer the question, state briefly that the retrieved snippets did not directly answer it and provide a helpful General Knowledge answer.\n"
        "NEVER fabricate document references, filenames, or page numbers for general knowledge statements."
        f" {style_hint}{extra}"
    )

    augmented_prompt = (
        f"Retrieved Workspace Document Excerpts:\n\n{context_text}\n\n"
        f"User Question: {question}"
    )
    return augmented_prompt, system_instruction
