"""End-to-end backend tests for CogniRAG FastAPI, SQLite, RAG (FAISS/NumPy), Gemini, Study Mode, and PDF export."""

from __future__ import annotations

import io
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from reportlab.pdfgen import canvas as rl_canvas

import backend.app as app_module
import backend.config as config_module
import backend.database as db_module
import backend.rag_engine as rag_module


def _make_sample_pdf(pages: list[str]) -> bytes:
    """Create a real multi-page PDF in memory for testing page-preserving extraction."""
    buf = io.BytesIO()
    c = rl_canvas.Canvas(buf)
    for page_text in pages:
        y = 750
        for line in page_text.split("\n"):
            c.drawString(72, y, line)
            y -= 18
        c.showPage()
    c.save()
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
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

    with TestClient(app_module.app) as tc:
        yield tc


def test_health_and_settings(client: TestClient) -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["default_model"] == "gemini-3.5-flash-lite"
    assert body["api_key_configured"] is True

    s_res = client.get("/api/settings")
    assert s_res.status_code == 200
    assert s_res.json()["settings"]["default_model"] == "gemini-3.5-flash-lite"

    upd = client.put("/api/settings", json={"rag_top_k": 4, "font_scale": "comfortable"})
    assert upd.status_code == 200
    assert upd.json()["settings"]["rag_top_k"] == 4
    assert upd.json()["settings"]["font_scale"] == "comfortable"


def test_workspace_crud_and_isolation(client: TestClient) -> None:
    res = client.get("/api/workspaces")
    assert res.status_code == 200
    names = [w["name"] for w in res.json()["workspaces"]]
    assert "College Notes" in names
    assert "Research" in names

    c1 = client.post("/api/workspaces", json={"name": "Biology Lab", "description": "Cell notes"})
    assert c1.status_code == 201
    ws1 = c1.json()["workspace"]["id"]

    c2 = client.post("/api/workspaces", json={"name": "History Archive", "description": "World history"})
    assert c2.status_code == 201
    ws2 = c2.json()["workspace"]["id"]

    # Upload distinct docs into ws1 and ws2
    pdf_bytes = _make_sample_pdf([
        "Mitochondria are double-membrane organelles that generate ATP via oxidative phosphorylation.",
        "Chloroplasts perform photosynthesis in plant cells using chlorophyll.",
    ])
    up1 = client.post(
        f"/api/workspaces/{ws1}/documents",
        files={"files": ("cell_biology.pdf", pdf_bytes, "application/pdf")},
    )
    assert up1.status_code == 200
    assert up1.json()["documents"][0]["status"] == "indexed"
    assert up1.json()["documents"][0]["page_count"] == 2

    # Duplicate upload in same workspace should yield error
    dup = client.post(
        f"/api/workspaces/{ws1}/documents",
        files={"files": ("cell_biology_copy.pdf", pdf_bytes, "application/pdf")},
    )
    assert dup.status_code == 400

    # Upload markdown doc in ws2
    md_bytes = b"# Industrial Revolution\n\nSteam engines transformed textile manufacturing in Britain.\n"
    up2 = client.post(
        f"/api/workspaces/{ws2}/documents",
        files={"files": ("history.md", md_bytes, "text/markdown")},
    )
    assert up2.status_code == 200
    assert up2.json()["documents"][0]["status"] == "indexed"

    # Search ws1 for history -> must NOT leak ws2 docs
    s_bio = client.post(f"/api/workspaces/{ws1}/rag/search", json={"query": "oxidative phosphorylation ATP", "top_k": 3})
    assert s_bio.status_code == 200
    bio_hits = s_bio.json()["results"]
    assert len(bio_hits) >= 1
    assert bio_hits[0]["filename"] == "cell_biology.pdf"
    assert bio_hits[0]["page_number"] == 1

    s_cross = client.post(f"/api/workspaces/{ws1}/rag/search", json={"query": "Industrial Revolution steam engines", "top_k": 3})
    assert s_cross.status_code == 200
    assert all(hit["filename"] != "history.md" for hit in s_cross.json()["results"])

    # Rename & delete workspace
    ren = client.patch(f"/api/workspaces/{ws2}", json={"name": "Modern History"})
    assert ren.status_code == 200
    assert ren.json()["workspace"]["name"] == "Modern History"

    dele = client.delete(f"/api/workspaces/{ws2}")
    assert dele.status_code == 200


def test_rag_chat_memory_edit_regenerate_and_pdf_export(client: TestClient) -> None:
    ws_id = client.get("/api/workspaces").json()["workspaces"][0]["id"]

    pdf_bytes = _make_sample_pdf([
        "Project Aurora launches on October 14, 2026 with a budget of $42,000.",
        "The lead architect for Project Aurora is Dr. Elena Vance.",
    ])
    up = client.post(
        f"/api/workspaces/{ws_id}/documents",
        files={"files": ("aurora_brief.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    doc_id = up.json()["documents"][0]["id"]

    # Create conversation
    conv_res = client.post(f"/api/workspaces/{ws_id}/conversations", json={"rag_enabled": True})
    assert conv_res.status_code == 201
    conv_id = conv_res.json()["conversation"]["id"]

    # Turn 1: Grounded RAG question (non-streaming for deterministic assertion)
    t1 = client.post(
        f"/api/conversations/{conv_id}/messages",
        json={"content": "When does Project Aurora launch and what is its budget?", "rag_enabled": True, "stream": False},
    )
    assert t1.status_code == 200
    d1 = t1.json()
    assert "October 14" in d1["assistant_message"]["content"] or "42,000" in d1["assistant_message"]["content"]
    assert d1["conversation"]["previous_interaction_id"] is not None
    assert len(d1["assistant_message"]["sources"]) >= 1
    assert d1["assistant_message"]["sources"][0]["filename"] == "aurora_brief.pdf"
    assert d1["assistant_message"]["sources"][0]["page_number"] == 1
    first_user_msg_id = d1["user_message"]["id"]

    # Turn 2: Follow-up testing conversation memory
    t2 = client.post(
        f"/api/conversations/{conv_id}/messages",
        json={"content": "Who is the lead architect for that project?", "rag_enabled": True, "stream": False},
    )
    assert t2.status_code == 200
    assert "Elena Vance" in t2.json()["assistant_message"]["content"]

    # Search conversations by message content
    search_res = client.get(f"/api/workspaces/{ws_id}/conversations", params={"q": "Elena Vance"})
    assert search_res.status_code == 200
    assert len(search_res.json()["conversations"]) == 1

    # Export PDF and verify valid PDF bytes
    pdf_res = client.get(f"/api/conversations/{conv_id}/export/pdf")
    assert pdf_res.status_code == 200
    assert pdf_res.headers["content-type"] == "application/pdf"
    assert pdf_res.content.startswith(b"%PDF-")
    assert len(pdf_res.content) > 1500

    # Edit first user message -> replaces downstream messages and answers new question
    edit_res = client.patch(
        f"/api/conversations/{conv_id}/messages/{first_user_msg_id}",
        json={"content": "Who is the lead architect of Project Aurora?", "rag_enabled": True, "stream": False},
    )
    assert edit_res.status_code == 200
    assert "Elena Vance" in edit_res.json()["assistant_message"]["content"]

    # Regenerate last response
    regen_res = client.post(
        f"/api/conversations/{conv_id}/regenerate",
        json={"rag_enabled": True, "stream": False},
    )
    assert regen_res.status_code == 200
    assert "Elena Vance" in regen_res.json()["assistant_message"]["content"]

    # Study Mode: Generate MCQs, Flashcards, and Summary from aurora_brief.pdf
    mcq_res = client.post(
        f"/api/workspaces/{ws_id}/study/generate",
        json={"item_type": "mcq", "document_ids": [doc_id], "count": 3},
    )
    assert mcq_res.status_code == 201
    mcq_item = mcq_res.json()["item"]
    assert len(mcq_item["payload"]["questions"]) >= 1
    assert len(mcq_item["payload"]["questions"][0]["options"]) == 4

    fc_res = client.post(
        f"/api/workspaces/{ws_id}/study/generate",
        json={"item_type": "flashcard", "document_ids": [doc_id], "count": 3},
    )
    assert fc_res.status_code == 201
    fc_item = fc_res.json()["item"]
    assert len(fc_item["payload"]["cards"]) >= 1

    prog_res = client.patch(
        f"/api/study/{fc_item['id']}/progress",
        json={"progress": {"statuses": {fc_item["payload"]["cards"][0]["id"]: "known"}}},
    )
    assert prog_res.status_code == 200
    assert prog_res.json()["item"]["progress"]["statuses"][fc_item["payload"]["cards"][0]["id"]] == "known"

    sum_res = client.post(
        f"/api/workspaces/{ws_id}/study/generate",
        json={"item_type": "summary", "document_ids": [doc_id], "count": 3},
    )
    assert sum_res.status_code == 201
    assert len(sum_res.json()["item"]["payload"]["important_points"]) >= 1

    # Re-index and delete document
    reidx = client.post(f"/api/workspaces/{ws_id}/documents/{doc_id}/reindex")
    assert reidx.status_code == 200
    assert reidx.json()["document"]["status"] == "indexed"

    del_doc = client.delete(f"/api/workspaces/{ws_id}/documents/{doc_id}")
    assert del_doc.status_code == 200
