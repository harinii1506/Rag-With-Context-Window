"""Tests for the three CogniRAG answering modes: general, document_rag, and hybrid."""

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


def _make_pdf(pages: list[str]) -> bytes:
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


def _get_research_ws_id(client: TestClient) -> str:
    wss = client.get("/api/workspaces").json()["workspaces"]
    research = next(w for w in wss if w["name"] == "Research")
    return research["id"]


def test_1_2_3_zero_documents_all_three_modes(client: TestClient) -> None:
    ws_id = _get_research_ws_id(client)
    assert client.get(f"/api/workspaces/{ws_id}/documents").json()["documents"] == []

    # TEST 1: GENERAL AI with 0 docs
    c_gen = client.post(
        f"/api/workspaces/{ws_id}/conversations", json={"mode": "general"}
    ).json()["conversation"]["id"]
    r_gen = client.post(
        f"/api/conversations/{c_gen}/messages",
        json={"content": "Types of flowers?", "mode": "general", "stream": False},
    )
    assert r_gen.status_code == 200
    gen_data = r_gen.json()
    assert gen_data["conversation"]["mode"] == "general"
    assert gen_data["assistant_message"]["sources"] == []
    gen_text = gen_data["assistant_message"]["content"].lower()
    assert len(gen_text) > 40
    assert any(f in gen_text for f in ("rose", "tulip", "lily", "daisy", "sunflower", "orchid", "annual", "perennial"))

    # Follow-up in General AI (memory test)
    r_gen_follow = client.post(
        f"/api/conversations/{c_gen}/messages",
        json={"content": "Which one from your previous answer blooms in summer and tracks the sun?", "mode": "general", "stream": False},
    )
    assert r_gen_follow.status_code == 200
    assert len(r_gen_follow.json()["assistant_message"]["content"]) > 10

    # TEST 2: DOCUMENT RAG with 0 docs -> friendly upload prompt (no general knowledge)
    c_rag = client.post(
        f"/api/workspaces/{ws_id}/conversations", json={"mode": "document_rag"}
    ).json()["conversation"]["id"]
    r_rag = client.post(
        f"/api/conversations/{c_rag}/messages",
        json={"content": "Types of flowers?", "mode": "document_rag", "stream": False},
    )
    assert r_rag.status_code == 200
    rag_data = r_rag.json()
    assert rag_data["conversation"]["mode"] == "document_rag"
    assert rag_data["assistant_message"]["sources"] == []
    rag_text = rag_data["assistant_message"]["content"].lower()
    assert "upload" in rag_text
    assert "no documents" in rag_text

    # TEST 2b: Streaming DOCUMENT RAG with 0 docs also yields friendly message cleanly
    events: list[dict] = []
    with client.stream(
        "POST",
        f"/api/conversations/{c_rag}/messages",
        json={"content": "Types of flowers?", "mode": "document_rag", "stream": True},
    ) as stream_res:
        assert stream_res.status_code == 200
        for line in stream_res.iter_lines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))
    assert any(e["type"] == "done" for e in events)
    done_ev = next(e for e in events if e["type"] == "done")
    assert "upload" in done_ev["assistant_message"]["content"].lower()

    # TEST 3: HYBRID AI with 0 docs -> answers via general knowledge
    c_hyb = client.post(
        f"/api/workspaces/{ws_id}/conversations", json={"mode": "hybrid"}
    ).json()["conversation"]["id"]
    r_hyb = client.post(
        f"/api/conversations/{c_hyb}/messages",
        json={"content": "Types of flowers?", "mode": "hybrid", "stream": False},
    )
    assert r_hyb.status_code == 200
    hyb_data = r_hyb.json()
    assert hyb_data["conversation"]["mode"] == "hybrid"
    assert hyb_data["assistant_message"]["sources"] == []
    hyb_text = hyb_data["assistant_message"]["content"].lower()
    assert len(hyb_text) > 40
    assert any(f in hyb_text for f in ("rose", "tulip", "lily", "daisy", "sunflower", "orchid", "annual", "perennial"))


def test_4_5_6_7_document_rag_hybrid_pdf_isolation_and_memory(client: TestClient) -> None:
    ws_ml = _get_research_ws_id(client)
    ws_other = client.post(
        "/api/workspaces", json={"name": "Astronomy Notes", "description": "Planets"}
    ).json()["workspace"]["id"]

    ml_pdf = _make_pdf([
        "Supervised learning trains models using labeled input-output pairs.",
        "Gradient descent updates model weights by minimizing a differentiable loss function.",
    ])
    astro_pdf = _make_pdf([
        "Jupiter is the largest planet in the Solar System and has the Great Red Spot.",
    ])

    up_ml = client.post(
        f"/api/workspaces/{ws_ml}/documents",
        files={"files": ("ml_notes.pdf", ml_pdf, "application/pdf")},
    )
    assert up_ml.status_code == 200 and up_ml.json()["documents"][0]["status"] == "indexed"

    up_astro = client.post(
        f"/api/workspaces/{ws_other}/documents",
        files={"files": ("astronomy.pdf", astro_pdf, "application/pdf")},
    )
    assert up_astro.status_code == 200 and up_astro.json()["documents"][0]["status"] == "indexed"

    # TEST 4: DOCUMENT RAG with uploaded PDF
    c_rag = client.post(
        f"/api/workspaces/{ws_ml}/conversations", json={"mode": "document_rag"}
    ).json()["conversation"]["id"]
    r_rag = client.post(
        f"/api/conversations/{c_rag}/messages",
        json={"content": "How does gradient descent update model weights?", "mode": "document_rag", "stream": False},
    )
    assert r_rag.status_code == 200
    rag_msg = r_rag.json()["assistant_message"]
    assert "loss" in rag_msg["content"].lower() or "weights" in rag_msg["content"].lower()
    assert len(rag_msg["sources"]) >= 1
    assert any(s["filename"] == "ml_notes.pdf" and s["page_number"] == 2 for s in rag_msg["sources"])

    # TEST 7 (memory in Document RAG)
    r_rag_follow = client.post(
        f"/api/conversations/{c_rag}/messages",
        json={"content": "What was the first type of learning mentioned in those notes?", "mode": "document_rag", "stream": False},
    )
    assert r_rag_follow.status_code == 200
    assert "supervised" in r_rag_follow.json()["assistant_message"]["content"].lower()

    # TEST 5: HYBRID with uploaded PDF (partially covered question)
    c_hyb = client.post(
        f"/api/workspaces/{ws_ml}/conversations", json={"mode": "hybrid"}
    ).json()["conversation"]["id"]
    r_hyb = client.post(
        f"/api/conversations/{c_hyb}/messages",
        json={
            "content": "Explain supervised learning and give real-world applications like spam filtering.",
            "mode": "hybrid",
            "stream": False,
        },
    )
    assert r_hyb.status_code == 200
    hyb_msg = r_hyb.json()["assistant_message"]
    assert len(hyb_msg["sources"]) >= 1
    assert hyb_msg["sources"][0]["filename"] == "ml_notes.pdf"
    assert hyb_msg["sources"][0]["page_number"] == 1
    assert "supervised" in hyb_msg["content"].lower()
    assert "spam" in hyb_msg["content"].lower() or "general" in hyb_msg["content"].lower()

    # TEST 7 (memory in Hybrid)
    r_hyb_follow = client.post(
        f"/api/conversations/{c_hyb}/messages",
        json={"content": "Give one more example of that.", "mode": "hybrid", "stream": False},
    )
    assert r_hyb_follow.status_code == 200
    assert len(r_hyb_follow.json()["assistant_message"]["content"]) > 15

    # TEST 6: WORKSPACE ISOLATION
    s_ml = client.post(
        f"/api/workspaces/{ws_ml}/rag/search",
        json={"query": "Jupiter Great Red Spot", "top_k": 5},
    ).json()["results"]
    assert all(hit["filename"] != "astronomy.pdf" for hit in s_ml)

    s_astro = client.post(
        f"/api/workspaces/{ws_other}/rag/search",
        json={"query": "Gradient descent weights", "top_k": 5},
    ).json()["results"]
    assert all(hit["filename"] != "ml_notes.pdf" for hit in s_astro)
