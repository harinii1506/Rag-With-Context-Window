# CogniRAG — AI Assistant with Your Knowledge

CogniRAG is a full-stack AI knowledge assistant combining a Python FastAPI + SQLite + FAISS/NumPy RAG backend with a React + TypeScript + Three.js editorial interface.

## Preserved Existing CLI
Your original Gemini CLI chatbot remains preserved and runnable at any time:
```powershell
.\.venv\Scripts\python.exe gemini_sdk.py
```
- Model: `gemini-3.5-flash-lite`
- SDK: `google-genai`
- Memory: `previous_interaction_id` via `client.interactions.create(...)`

## Running CogniRAG (Full Web App)

### Option 1: Single Command (FastAPI serving API + built frontend)
```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000
```
Open `http://127.0.0.1:8000` in your browser.

### Option 2: Development Mode (Hot-reloading Backend + Vite Frontend)
Terminal 1 (Backend):
```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload
```
Terminal 2 (Frontend):
```powershell
cd frontend
npm run dev
```
Open `http://localhost:5173` in your browser.

## Environment Configuration
Set `GEMINI_API_KEY` (or `gemini_api_key`) in `.env` at the project root. Keys stay strictly on the backend and are never exposed to the browser.

## Running Tests & Build Checks
Backend integration tests (SQLite, RAG, FAISS/NumPy, Gemini API, Study Mode, PDF export):
```powershell
.\.venv\Scripts\python.exe -m pytest -v tests/
```
Frontend TypeScript & Vite production build:
```powershell
cd frontend
npm run typecheck
npm run build
```
