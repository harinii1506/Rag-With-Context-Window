"""Gemini-powered Study Mode (MCQs, Flashcards, Study Summaries) grounded in workspace documents."""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any

from backend.config import DEFAULT_MODEL
from backend.database import new_id, utc_now
from backend.gemini_client import create_interaction


class StudyGenerationError(Exception):
    """Raised when study content cannot be generated."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _extract_json_payload(raw_text: str) -> dict[str, Any]:
    """Parse JSON from Gemini output even if wrapped in markdown fences."""
    cleaned = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        return json.loads(cleaned[start : end + 1])
    raise StudyGenerationError("Gemini returned an unreadable study format. Please retry.", status_code=502)


def _gather_study_context(
    conn: sqlite3.Connection,
    workspace_id: str,
    document_ids: list[str] | None,
    max_chars: int = 24000,
) -> tuple[str, list[str], list[str]]:
    """Collect balanced document chunks strictly within the target workspace."""
    if document_ids:
        placeholders = ",".join("?" for _ in document_ids)
        docs = conn.execute(
            f"""
            SELECT id, filename FROM documents
            WHERE workspace_id = ? AND status = 'indexed' AND id IN ({placeholders})
            ORDER BY created_at ASC
            """,
            (workspace_id, *document_ids),
        ).fetchall()
    else:
        docs = conn.execute(
            """
            SELECT id, filename FROM documents
            WHERE workspace_id = ? AND status = 'indexed'
            ORDER BY created_at ASC
            """,
            (workspace_id,),
        ).fetchall()

    if not docs:
        raise StudyGenerationError(
            "No indexed documents available in this workspace. Upload and index documents first.",
            status_code=400,
        )

    used_doc_ids = [d["id"] for d in docs]
    used_filenames = [d["filename"] for d in docs]
    per_doc_budget = max(3000, max_chars // len(docs))

    context_parts: list[str] = []
    total_len = 0
    for doc in docs:
        chunks = conn.execute(
            """
            SELECT chunk_index, page_number, section_label, content
            FROM chunks
            WHERE document_id = ? AND workspace_id = ?
            ORDER BY chunk_index ASC
            """,
            (doc["id"], workspace_id),
        ).fetchall()

        doc_len = 0
        for ch in chunks:
            loc = f"Page {ch['page_number']}" if ch["page_number"] is not None else (ch["section_label"] or "Section")
            entry = f"[{doc['filename']} | {loc}]\n{ch['content']}"
            if doc_len + len(entry) > per_doc_budget and doc_len > 0:
                break
            if total_len + len(entry) > max_chars and total_len > 0:
                break
            context_parts.append(entry)
            doc_len += len(entry)
            total_len += len(entry)

    return "\n\n---\n\n".join(context_parts), used_doc_ids, used_filenames


def generate_study_item(
    conn: sqlite3.Connection,
    *,
    workspace_id: str,
    item_type: str,
    document_ids: list[str] | None = None,
    count: int = 5,
    topic: str = "",
    model: str = DEFAULT_MODEL,
) -> dict[str, Any]:
    """Generate and persist grounded MCQs, flashcards, or a study summary."""
    if item_type not in {"mcq", "flashcard", "summary"}:
        raise StudyGenerationError("item_type must be 'mcq', 'flashcard', or 'summary'.", status_code=400)

    context_text, used_doc_ids, used_filenames = _gather_study_context(conn, workspace_id, document_ids)
    count = max(3, min(int(count), 15))
    topic_clause = f" Focus specifically on the topic: '{topic.strip()}'." if topic.strip() else ""
    doc_label = ", ".join(used_filenames[:3]) + ("..." if len(used_filenames) > 3 else "")

    if item_type == "mcq":
        prompt = f"""Generate {count} multiple-choice questions strictly from the study documents below.{topic_clause}
Return ONLY valid JSON with this exact shape:
{{
  "title": "Short quiz title",
  "questions": [
    {{
      "id": "q1",
      "question": "Question text?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 0,
      "explanation": "Brief explanation grounded in the document.",
      "source_ref": "filename.pdf, Page 2"
    }}
  ]
}}
Rules:
- Exactly 4 options per question.
- correct_index must be 0, 1, 2, or 3.
- Use ONLY facts present in the provided documents and cite actual filenames/pages or sections.

Documents:
{context_text}"""
        default_title = f"MCQ Quiz • {doc_label}"
    elif item_type == "flashcard":
        prompt = f"""Generate {count} active-recall flashcards strictly from the study documents below.{topic_clause}
Return ONLY valid JSON with this exact shape:
{{
  "title": "Flashcard deck title",
  "cards": [
    {{
      "id": "c1",
      "front": "Clear prompt, concept, or question",
      "back": "Accurate concise answer from the document",
      "source_ref": "filename.pdf, Page 1"
    }}
  ]
}}
Rules:
- Use ONLY facts present in the provided documents and cite actual filenames/pages or sections.

Documents:
{context_text}"""
        default_title = f"Flashcards • {doc_label}"
    else:
        prompt = f"""Create a structured study summary strictly from the study documents below.{topic_clause}
Return ONLY valid JSON with this exact shape:
{{
  "title": "Study summary title",
  "important_points": ["Key takeaway 1", "Key takeaway 2"],
  "short_notes": ["Concise revision note 1", "Concise revision note 2"],
  "key_definitions": [
    {{
      "term": "Concept name",
      "definition": "Clear definition from the documents",
      "source_ref": "filename.pdf, Page 1"
    }}
  ],
  "topic_explanations": [
    {{
      "topic": "Topic heading",
      "explanation": "Clear topic-wise explanation grounded in the documents",
      "source_ref": "filename.pdf, Page 2"
    }}
  ]
}}
Rules:
- Use ONLY information present in the provided documents and cite actual filenames/pages or sections.

Documents:
{context_text}"""
        default_title = f"Study Summary • {doc_label}"

    result = create_interaction(
        prompt=prompt,
        model=model or DEFAULT_MODEL,
        system_instruction=(
            "You are CogniRAG Study Mode. Output strictly valid JSON matching the requested schema, "
            "grounded exclusively in the supplied document excerpts."
        ),
        temperature=0.3,
    )

    payload = _extract_json_payload(result.text)
    title = str(payload.get("title") or default_title).strip()

    if item_type == "mcq":
        questions = payload.get("questions") or []
        if not isinstance(questions, list) or not questions:
            raise StudyGenerationError("No MCQ questions were generated from the documents.", status_code=502)
        normalized_q = []
        for idx, q in enumerate(questions, start=1):
            opts = list(q.get("options") or [])[:4]
            while len(opts) < 4:
                opts.append("None of the above")
            c_idx = int(q.get("correct_index", 0))
            if c_idx < 0 or c_idx > 3:
                c_idx = 0
            normalized_q.append(
                {
                    "id": str(q.get("id") or f"q{idx}"),
                    "question": str(q.get("question") or "").strip(),
                    "options": [str(o) for o in opts],
                    "correct_index": c_idx,
                    "explanation": str(q.get("explanation") or "").strip(),
                    "source_ref": str(q.get("source_ref") or doc_label),
                }
            )
        payload = {"title": title, "questions": normalized_q}
        initial_progress: dict[str, Any] = {"selected_answers": {}, "submitted": False, "score": 0}
    elif item_type == "flashcard":
        cards = payload.get("cards") or []
        if not isinstance(cards, list) or not cards:
            raise StudyGenerationError("No flashcards were generated from the documents.", status_code=502)
        normalized_cards = []
        for idx, c in enumerate(cards, start=1):
            normalized_cards.append(
                {
                    "id": str(c.get("id") or f"c{idx}"),
                    "front": str(c.get("front") or "").strip(),
                    "back": str(c.get("back") or "").strip(),
                    "source_ref": str(c.get("source_ref") or doc_label),
                }
            )
        payload = {"title": title, "cards": normalized_cards}
        initial_progress = {"statuses": {}}
    else:
        payload = {
            "title": title,
            "important_points": [str(x) for x in (payload.get("important_points") or [])],
            "short_notes": [str(x) for x in (payload.get("short_notes") or [])],
            "key_definitions": list(payload.get("key_definitions") or []),
            "topic_explanations": list(payload.get("topic_explanations") or []),
        }
        initial_progress = {}

    item_id = new_id()
    now = utc_now()
    conn.execute(
        """
        INSERT INTO study_items (
            id, workspace_id, item_type, title, document_ids_json, payload_json, progress_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            item_id,
            workspace_id,
            item_type,
            title,
            json.dumps(used_doc_ids),
            json.dumps(payload),
            json.dumps(initial_progress),
            now,
            now,
        ),
    )

    row = conn.execute("SELECT * FROM study_items WHERE id = ?", (item_id,)).fetchone()
    return serialize_study_row(row)


def serialize_study_row(row: sqlite3.Row) -> dict[str, Any]:
    """Serialize a study_items row with parsed JSON structures."""
    return {
        "id": row["id"],
        "workspace_id": row["workspace_id"],
        "item_type": row["item_type"],
        "title": row["title"],
        "document_ids": json.loads(row["document_ids_json"] or "[]"),
        "payload": json.loads(row["payload_json"] or "{}"),
        "progress": json.loads(row["progress_json"] or "{}"),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
