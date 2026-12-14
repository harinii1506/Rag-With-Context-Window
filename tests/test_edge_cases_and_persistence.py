"""Additional integration tests: SSE streaming, stop persistence, DOCX/TXT/MD, missing-answer RAG, and restart persistence."""

from __future__ import annotations

import io
import json
from pathlib import Path

import pytest
from docx import Document as DocxDocument
from fastapi.testclient import TestClient

import backend.app as app_module
import backend.config as config_module
import backend.database as db_module
import backend.rag_engine as rag_module


def _patch_tmp_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_dir = tmp_path / "data"
    uploads_dir = data_dir / "uploads"
    vectors_dir = data_dir / "vectors"
    db_path = data_dir / "cognirag.db"

    monkeypatch.setattr(config_module, "DATA_DIR", data_dir)
    monkeypatch.setattr(config_module, "UPLOADS_DIR", uploads_dir)
    monkeypatch.setattr(config_module, "VECTORS_DIR", vectors_dir)
    monkeypatch.setattr(config_module, "DB_PATH", db_path)

    monkeypatch.setattr(db_module, "DB_PATH", db_path)
    monkeypatch.setattr(rag_module, "UPLOADS_DIR", uploads_dir)
    monkeypatch.setattr(rag_module, "VECTORS_DIR", vectors_dir)


def _make_docx_bytes(heading: str, body: str) -> bytes:
    doc = DocxDocument()
    doc.add_heading(heading, level=1)
    doc.add_paragraph(body)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def test_docx_txt_md_streaming_stop_and_missing_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_tmp_storage(tmp_path, monkeypatch)

    with TestClient(app_module.app) as client:
        ws_id = client.get("/api/workspaces").json()["workspaces"][0]["id"]

        # Upload DOCX, TXT, MD
        docx_bytes = _make_docx_bytes(
            "Quantum Caching",
            "CogniRAG uses FAISS IndexFlatIP with normalized 3072-dimensional vectors.",
        )
        txt_bytes = b"Line one of plain notes.\nThe deployment port for CogniRAG backend is 8000.\n"
        md_bytes = b"# Architecture\n\nSQLite stores workspaces, chunks, conversations, and study items.\n"

        up = client.post(
            f"/api/workspaces/{ws_id}/documents",
            files=[
                ("files", ("spec.docx", docx_bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")),
                ("files", ("notes.txt", txt_bytes, "text/plain")),
                ("files", ("arch.md", md_bytes, "text/markdown")),
            ],
        )
        assert up.status_code == 200
        docs = up.json()["documents"]
        assert len(docs) == 3
        assert all(d["status"] == "indexed" for d in docs)

        # Verify TXT/MD/DOCX do NOT invent page numbers
        search_res = client.post(
            f"/api/workspaces/{ws_id}/rag/search",
            json={"query": "deployment port 8000", "top_k": 3},
        )
        assert search_res.status_code == 200
        hits = search_res.json()["results"]
        assert any(h["filename"] == "notes.txt" and h["page_number"] is None and h["section_label"] for h in hits)

        # Create conversation and test SSE streaming
        conv_id = client.post(f"/api/workspaces/{ws_id}/conversations", json={"rag_enabled": True}).json()["conversation"]["id"]
        events: list[dict] = []
        with client.stream(
            "POST",
            f"/api/conversations/{conv_id}/messages",
            json={"content": "What deployment port is listed in notes.txt?", "rag_enabled": True, "stream": True},
        ) as resp:
            assert resp.status_code == 200
            for line in resp.iter_lines():
                if line.startswith("data:"):
                    events.append(json.loads(line[5:].strip()))

        event_types = [e["type"] for e in events]
        assert "start" in event_types
        assert "done" in event_types
        done_ev = next(e for e in events if e["type"] == "done")
        assert "8000" in done_ev["assistant_message"]["content"]

        # Test stop endpoint persists stopped status
        ai_msg_id = done_ev["assistant_message"]["id"]
        stop_res = client.post(
            f"/api/conversations/{conv_id}/messages/{ai_msg_id}/stop",
            json={"partial_content": "Partial answer before stop"},
        )
        assert stop_res.status_code == 200
        assert stop_res.json()["message"]["status"] == "stopped"
        assert stop_res.json()["message"]["content"] == "Partial answer before stop"

        # Test question whose answer is NOT in uploaded documents
        miss = client.post(
            f"/api/conversations/{conv_id}/messages",
            json={"content": "What is the secret launch code for Submarine X-99?", "rag_enabled": True, "stream": False},
        )
        assert miss.status_code == 200
        miss_text = miss.json()["assistant_message"]["content"].lower()
        assert any(
            phrase in miss_text
            for phrase in ("do not contain", "does not contain", "not mentioned", "no information", "cannot find", "not found")
        )


def test_persistence_across_app_restart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_tmp_storage(tmp_path, monkeypatch)

    # Session 1: Create workspace, upload doc, create chat
    with TestClient(app_module.app) as client1:
        ws = client1.post("/api/workspaces", json={"name": "Restart Persistence Lab"}).json()["workspace"]
        ws_id = ws["id"]
        up = client1.post(
            f"/api/workspaces/{ws_id}/documents",
            files={"files": ("persist.md", b"# Persistence\n\nCogniRAG survives restarts cleanly.\n", "text/markdown")},
        )
        assert up.status_code == 200
        conv = client1.post(f"/api/workspaces/{ws_id}/conversations", json={"title": "Saved Thread"}).json()["conversation"]
        conv_id = conv["id"]
        msg = client1.post(
            f"/api/conversations/{conv_id}/messages",
            json={"content": "Does CogniRAG survive restarts?", "rag_enabled": True, "stream": False},
        )
        assert msg.status_code == 200

    # Session 2: Fresh TestClient on same SQLite + vector dir
    with TestClient(app_module.app) as client2:
        workspaces = client2.get("/api/workspaces").json()["workspaces"]
        assert any(w["id"] == ws_id and w["name"] == "Restart Persistence Lab" for w in workspaces)
        docs = client2.get(f"/api/workspaces/{ws_id}/documents").json()["documents"]
        assert len(docs) == 1 and docs[0]["status"] == "indexed"
        conv_detail = client2.get(f"/api/conversations/{conv_id}").json()
        assert conv_detail["conversation"]["title"] == "Saved Thread"
        assert len(conv_detail["messages"]) == 2
        rag_hit = client2.post(f"/api/workspaces/{ws_id}/rag/search", json={"query": "survives restarts", "top_k": 2}).json()
        assert len(rag_hit["results"]) >= 1
