"""Central configuration and security defaults for CogniRAG backend."""

from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_PATH = PROJECT_ROOT / ".env"

# Load .env without overriding already-set process env vars
load_dotenv(dotenv_path=ENV_PATH)

DATA_DIR = PROJECT_ROOT / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
VECTORS_DIR = DATA_DIR / "vectors"
DB_PATH = DATA_DIR / "cognirag.db"

DEFAULT_MODEL = "gemini-3.5-flash-lite"
EMBEDDING_MODEL = "gemini-embedding-001"

SUPPORTED_MODELS: list[dict[str, str]] = [
    {"id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash-Lite (Default)"},
    {"id": "gemini-3.5-flash", "label": "Gemini 3.5 Flash"},
    {"id": "gemini-2.5-flash-lite", "label": "Gemini 2.5 Flash-Lite"},
    {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash"},
    {"id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro"},
    {"id": "gemini-3.1-flash-lite", "label": "Gemini 3.1 Flash-Lite"},
    {"id": "gemini-3.6-flash", "label": "Gemini 3.6 Flash"},
    {"id": "gemini-3.7-flash", "label": "Gemini 3.7 Flash"},
    {"id": "gemini-3.8-flash", "label": "Gemini 3.8 Flash"},
]

SUPPORTED_MODEL_IDS = {m["id"] for m in SUPPORTED_MODELS}

ALLOWED_EXTENSIONS = {".pdf", ".docx", ".txt", ".md"}
MAX_UPLOAD_SIZE_BYTES = 25 * 1024 * 1024  # 25 MB per file
DEFAULT_CHUNK_SIZE = 900
DEFAULT_CHUNK_OVERLAP = 150
DEFAULT_TOP_K = 5
MIN_SIMILARITY_SCORE = 0.30


def ensure_data_dirs() -> None:
    """Create persistent local data directories if missing."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    VECTORS_DIR.mkdir(parents=True, exist_ok=True)


def get_gemini_api_key() -> str:
    """Read Gemini API key securely supporting both uppercase and lowercase env keys."""
    load_dotenv(dotenv_path=ENV_PATH, override=False)
    key = (os.getenv("GEMINI_API_KEY") or os.getenv("gemini_api_key") or "").strip()
    if not key:
        raise RuntimeError(
            "Gemini API key is missing. Set GEMINI_API_KEY (or gemini_api_key) in .env."
        )
    return key


def is_api_key_configured() -> bool:
    """Return True if a non-empty Gemini API key is available."""
    load_dotenv(dotenv_path=ENV_PATH, override=False)
    return bool((os.getenv("GEMINI_API_KEY") or os.getenv("gemini_api_key") or "").strip())
