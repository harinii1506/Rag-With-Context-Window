"""Google Gemini SDK wrapper preserving gemini-3.5-flash-lite and Interactions API memory."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Iterator

from google import genai
from google.genai import errors as genai_errors

from backend.config import DEFAULT_MODEL, EMBEDDING_MODEL, get_gemini_api_key


class GeminiServiceError(Exception):
    """Structured error raised for Gemini API failures."""

    def __init__(self, message: str, status_code: int = 502, retryable: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.retryable = retryable


@dataclass
class InteractionResult:
    """Result from a non-streaming Gemini interaction call."""

    text: str
    interaction_id: str | None


@dataclass
class StreamChunk:
    """Normalized SSE chunk from a streaming Gemini interaction."""

    event_type: str
    text_delta: str | None = None
    interaction_id: str | None = None
    full_text: str | None = None


@lru_cache(maxsize=1)
def get_client() -> genai.Client:
    """Return a cached Google GenAI client using the backend environment API key."""
    return genai.Client(api_key=get_gemini_api_key())


def map_gemini_error(exc: Exception) -> GeminiServiceError:
    """Translate raw SDK/network exceptions into clean HTTP-aware service errors."""
    if isinstance(exc, GeminiServiceError):
        return exc

    msg = str(exc) or exc.__class__.__name__
    lower = msg.lower()

    if isinstance(exc, RuntimeError) and "api key" in lower:
        return GeminiServiceError(msg, status_code=500, retryable=False)

    if isinstance(exc, genai_errors.APIError):
        code = getattr(exc, "code", None) or 502
        if code == 429 or "resource_exhausted" in lower or "quota" in lower or "rate" in lower:
            return GeminiServiceError(
                "Gemini rate limit or quota reached. Please wait a moment and retry.",
                status_code=429,
                retryable=True,
            )
        if code in (401, 403) or "api_key" in lower or "permission" in lower:
            return GeminiServiceError(
                "Gemini API authentication failed. Verify the backend GEMINI_API_KEY configuration.",
                status_code=401,
                retryable=False,
            )
        if code == 400:
            return GeminiServiceError(f"Invalid Gemini request: {msg}", status_code=400, retryable=False)
        if code == 404:
            return GeminiServiceError(f"Requested Gemini model was not found: {msg}", status_code=404, retryable=False)
        return GeminiServiceError(f"Gemini API error ({code}): {msg}", status_code=502, retryable=True)

    if "error code: 400" in lower or "invalid_request" in lower:
        return GeminiServiceError(f"Invalid Gemini request: {msg}", status_code=400, retryable=False)
    if "429" in lower or "rate" in lower or "quota" in lower:
        return GeminiServiceError(
            "Gemini rate limit reached. Please wait briefly and retry.",
            status_code=429,
            retryable=True,
        )
    if "connect" in lower or "timeout" in lower or "getaddrinfo" in lower:
        return GeminiServiceError(
            "Unable to reach Gemini API. Check internet connectivity and retry.",
            status_code=503,
            retryable=True,
        )

    return GeminiServiceError(f"Gemini request failed: {msg}", status_code=502, retryable=True)


def _build_interaction_kwargs(
    *,
    model: str,
    prompt: str,
    previous_interaction_id: str | None = None,
    system_instruction: str | None = None,
    response_mime_type: str | None = None,
    temperature: float | None = None,
    stream: bool = False,
) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "model": model or DEFAULT_MODEL,
        "input": prompt,
    }
    if previous_interaction_id:
        kwargs["previous_interaction_id"] = previous_interaction_id
    if system_instruction:
        kwargs["system_instruction"] = system_instruction
    if response_mime_type:
        kwargs["response_mime_type"] = response_mime_type
    if temperature is not None:
        kwargs["generation_config"] = {"temperature": float(temperature)}
    if stream:
        kwargs["stream"] = True
    return kwargs


def create_interaction(
    *,
    prompt: str,
    model: str = DEFAULT_MODEL,
    previous_interaction_id: str | None = None,
    system_instruction: str | None = None,
    response_mime_type: str | None = None,
    temperature: float | None = None,
) -> InteractionResult:
    """Create a synchronous Gemini interaction preserving conversation memory."""
    try:
        client = get_client()
        kwargs = _build_interaction_kwargs(
            model=model,
            prompt=prompt,
            previous_interaction_id=previous_interaction_id,
            system_instruction=system_instruction,
            response_mime_type=response_mime_type,
            temperature=temperature,
            stream=False,
        )
        response = client.interactions.create(**kwargs)
        text = getattr(response, "output_text", None) or ""
        interaction_id = getattr(response, "id", None)
        return InteractionResult(text=text, interaction_id=interaction_id)
    except Exception as exc:
        raise map_gemini_error(exc) from exc


def stream_interaction(
    *,
    prompt: str,
    model: str = DEFAULT_MODEL,
    previous_interaction_id: str | None = None,
    system_instruction: str | None = None,
    temperature: float | None = None,
) -> Iterator[StreamChunk]:
    """Stream Gemini interaction deltas via the Interactions API."""
    try:
        client = get_client()
        kwargs = _build_interaction_kwargs(
            model=model,
            prompt=prompt,
            previous_interaction_id=previous_interaction_id,
            system_instruction=system_instruction,
            temperature=temperature,
            stream=True,
        )
        stream = client.interactions.create(**kwargs)
        current_id: str | None = None
        for event in stream:
            event_type = getattr(event, "event_type", "") or ""
            interaction_obj = getattr(event, "interaction", None)
            if interaction_obj is not None:
                eid = getattr(interaction_obj, "id", None)
                if eid:
                    current_id = eid

            delta_obj = getattr(event, "delta", None)
            text_delta = getattr(delta_obj, "text", None) if delta_obj is not None else None
            full_text = (
                getattr(interaction_obj, "output_text", None)
                if interaction_obj is not None and event_type == "interaction.completed"
                else None
            )

            if event_type == "interaction.created":
                yield StreamChunk(event_type="created", interaction_id=current_id)
            elif text_delta:
                yield StreamChunk(event_type="delta", text_delta=text_delta, interaction_id=current_id)
            elif event_type == "interaction.completed":
                yield StreamChunk(
                    event_type="completed",
                    interaction_id=current_id,
                    full_text=full_text,
                )
    except Exception as exc:
        raise map_gemini_error(exc) from exc


def embed_texts(texts: list[str], batch_size: int = 24) -> list[list[float]]:
    """Generate Gemini embeddings in batches using the verified embedding model."""
    if not texts:
        return []
    try:
        client = get_client()
        vectors: list[list[float]] = []
        for start in range(0, len(texts), batch_size):
            batch = texts[start : start + batch_size]
            resp = client.models.embed_content(model=EMBEDDING_MODEL, contents=batch)
            for item in resp.embeddings:
                vectors.append(list(item.values))
        return vectors
    except Exception as exc:
        raise map_gemini_error(exc) from exc
