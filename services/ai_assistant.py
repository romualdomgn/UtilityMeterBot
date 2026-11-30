"""Built-in AI Help Assistant powered by Google Gemini Flash-Lite and local Markdown knowledge base."""

from __future__ import annotations

import asyncio
import datetime
import logging
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

import config

logger = logging.getLogger(__name__)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_FALLBACK_LITE_MODELS: tuple[str, ...] = (
    "gemini-2.5-flash-lite",
    "gemini-flash-lite-latest",
)
EXCLUDED_MODEL_TOKENS: tuple[str, ...] = (
    "embedding",
    "imagen",
    "veo",
    "tts",
    "audio",
    "aqa",
    "bison",
    "gecko",
    "learnlm",
    "robotics",
    "computer-use",
    "deep-research",
)
COOLDOWN_TRANSIENT_SECONDS = 600.0
COOLDOWN_UNAVAILABLE_SECONDS = 21600.0
MAX_HISTORY_MESSAGES = 12
MAX_OUTPUT_TOKENS = 1536

SECTION_LABELS_RU: dict[str, str] = {
    "dashboard": "📊 Обзор",
    "submit": "💧 Подать показания",
    "history": "📜 История показаний",
    "photo": "📷 Фото счётчиков",
    "apartments": "🌆 Недвижимость (Настройки / Начальные показания / Аренда)",
    "families": "👨‍👩‍👧‍👦 Люди (Семьи и наниматели)",
    "admin": "🔧 Управление (Бэкап / Выгрузки / Справка)",
}

ROLE_LABELS_FOR_AI: dict[str, str] = {
    "admin": "Владелец (расширенный доступ)",
    "landlord": "Владелец",
    "tenant": "Наниматель",
}

_VERSION_RE = re.compile(r"gemini-(\d+)(?:\.(\d+))?")

_FILE_CACHE: dict[Path, tuple[float, str]] = {}
_MODEL_LIST_CACHE: tuple[float, list[str]] | None = None
_MODEL_COOLDOWNS: dict[str, float] = {}
_INFLIGHT_AI_USERS: set[int] = set()
_USER_LAST_CALL: dict[int, float] = {}
_USER_DAILY_COUNTS: dict[int, tuple[datetime.date, int]] = {}


class AIAssistantError(Exception):
    """Base error for AI assistant failures."""


class AIRateLimitError(AIAssistantError):
    """Raised when user exceeds concurrency, cooldown, or daily quota."""


class AIUnavailableError(AIAssistantError):
    """Raised when Gemini API is unavailable or misconfigured."""


@dataclass(frozen=True)
class AIAnswerResult:
    answer: str
    model: str


def reset_runtime_state() -> None:
    """Clear in-memory caches and rate limit counters (used in tests)."""
    global _MODEL_LIST_CACHE
    _FILE_CACHE.clear()
    _MODEL_LIST_CACHE = None
    _MODEL_COOLDOWNS.clear()
    _INFLIGHT_AI_USERS.clear()
    _USER_LAST_CALL.clear()
    _USER_DAILY_COUNTS.clear()


def is_ai_enabled() -> bool:
    return bool((config.GEMINI_API_KEY or "").strip())


def format_exc_brief(exc: BaseException) -> str:
    """Safe exception formatter: httpx.ReadTimeout often has an empty str(exc)."""
    msg = str(exc).strip()
    return f"{type(exc).__name__}: {msg}" if msg else type(exc).__name__


def _read_text_cached(path: Path) -> str:
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return ""
    cached = _FILE_CACHE.get(path)
    if cached is not None and cached[0] == mtime:
        return cached[1]
    try:
        content = path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    _FILE_CACHE[path] = (mtime, content)
    return content


def load_soul_and_knowledge() -> tuple[str, str]:
    """Load soul.md and knowledge_base.md from disk (auto-reloaded on file change)."""
    soul = _read_text_cached(config.AI_SOUL_FILE)
    knowledge = _read_text_cached(config.AI_KNOWLEDGE_FILE)
    return soul, knowledge


def _parse_gemini_version(model_id: str) -> tuple[int, int]:
    m = _VERSION_RE.search(model_id.lower())
    if not m:
        return (0, 0)
    return (int(m.group(1)), int(m.group(2) or 0))


def build_gemini_auto_lite_chain(available_models: list[str]) -> list[str]:
    """Build fast Flash-Lite chain: newest stable flash-lite -> flash-lite-preview -> gemini-flash-lite-latest."""
    stable: list[str] = []
    preview: list[str] = []

    for raw_name in available_models:
        mid = raw_name.removeprefix("models/").strip()
        low = mid.lower()
        if "flash-lite" not in low:
            continue
        if any(tok in low for tok in EXCLUDED_MODEL_TOKENS):
            continue
        if low == "gemini-flash-lite-latest":
            continue
        if "preview" in low or "exp" in low:
            if mid not in preview:
                preview.append(mid)
        else:
            if mid not in stable:
                stable.append(mid)

    stable.sort(key=lambda m: (_parse_gemini_version(m), m), reverse=True)
    preview.sort(key=lambda m: (_parse_gemini_version(m), m), reverse=True)

    chain = stable + preview
    if "gemini-flash-lite-latest" not in chain:
        chain.append("gemini-flash-lite-latest")
    if not chain:
        return list(DEFAULT_FALLBACK_LITE_MODELS)
    return chain


def _is_on_cooldown(model_id: str, now_mono: float) -> bool:
    until = _MODEL_COOLDOWNS.get(model_id, 0.0)
    if until <= now_mono:
        _MODEL_COOLDOWNS.pop(model_id, None)
        return False
    return True


def _set_cooldown(model_id: str, seconds: float) -> None:
    _MODEL_COOLDOWNS[model_id] = time.monotonic() + seconds


def _apply_cooldown_ordering(chain: list[str]) -> list[str]:
    now_mono = time.monotonic()
    fresh = [m for m in chain if not _is_on_cooldown(m, now_mono)]
    cooled = [m for m in chain if _is_on_cooldown(m, now_mono)]
    return fresh + cooled


async def _fetch_gemini_models(client: httpx.AsyncClient, api_key: str) -> list[str]:
    global _MODEL_LIST_CACHE
    now_mono = time.monotonic()
    if _MODEL_LIST_CACHE is not None and (now_mono - _MODEL_LIST_CACHE[0]) < config.AI_MODEL_CACHE_TTL_SECONDS:
        return list(_MODEL_LIST_CACHE[1])

    url = f"{GEMINI_API_BASE}/models"
    try:
        resp = await client.get(
            url,
            headers={"x-goog-api-key": api_key},
            timeout=httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0),
        )
        resp.raise_for_status()
        data = resp.json()
        models: list[str] = []
        for item in data.get("models") or []:
            methods = item.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            name = str(item.get("name") or "").removeprefix("models/").strip()
            if not name:
                continue
            low = name.lower()
            if any(tok in low for tok in EXCLUDED_MODEL_TOKENS):
                continue
            models.append(name)
        if models:
            _MODEL_LIST_CACHE = (now_mono, models)
            return list(models)
    except Exception as exc:
        logger.warning("Failed to list Gemini models (%s), using cached/default fallback", format_exc_brief(exc))

    if _MODEL_LIST_CACHE is not None:
        return list(_MODEL_LIST_CACHE[1])
    return list(DEFAULT_FALLBACK_LITE_MODELS)


async def resolve_model_chain(client: httpx.AsyncClient, api_key: str) -> list[str]:
    spec = (config.GEMINI_MODELS or "auto_lite").strip()
    if spec.lower() in ("auto_lite", "auto"):
        discovered = await _fetch_gemini_models(client, api_key)
        chain = build_gemini_auto_lite_chain(discovered)
    else:
        chain = [m.strip().removeprefix("models/") for m in spec.split(",") if m.strip()]
        if not chain:
            chain = list(DEFAULT_FALLBACK_LITE_MODELS)
    return _apply_cooldown_ordering(chain)


def build_system_prompt(
    role: str,
    section: str | None = None,
    notification_schedule: str | None = None,
) -> str:
    soul, knowledge = load_soul_and_knowledge()
    role_label = ROLE_LABELS_FOR_AI.get(role, "Пользователь")
    section_label = SECTION_LABELS_RU.get(section or "", section or "Главный экран")

    ctx_lines = [
        "## Контекст текущего обращения",
        f"- Роль пользователя: {role_label}",
        f"- Текущий раздел приложения: {section_label}",
    ]
    if notification_schedule:
        ctx_lines.append(f"- Настроенное время уведомлений пользователя: {notification_schedule}")
    if role == "tenant":
        ctx_lines.append(
            "- Важно: пользователь является Нанимателем. Отвечай только про функции, доступные Нанимателю "
            "(Обзор, Подать, История, Фото, изменение собственного имени)."
        )
    else:
        ctx_lines.append(
            "- Важно: не упоминай в ответе администратора и системные административные механики."
        )

    parts = [
        soul or (
            "Ты — встроенный помощник приложения Utility Meter Bot. "
            "Отвечай кратко и на русском языке строго по базе знаний приложения."
        ),
        "\n".join(ctx_lines),
        "## База знаний приложения (единственный источник фактов)\n\n"
        + (knowledge or "База знаний временно не загружена. Сообщи об этом пользователю."),
    ]
    return "\n\n---\n\n".join(parts)


def extract_visible_gemini_text(payload: dict[str, Any]) -> str:
    """Extract visible text from Gemini generateContent response, skipping hidden thought parts."""
    candidates = payload.get("candidates") or []
    if not candidates:
        return ""
    content = candidates[0].get("content") or {}
    parts = content.get("parts") or []
    chunks: list[str] = []
    for part in parts:
        if not isinstance(part, dict):
            continue
        if part.get("thought") is True:
            continue
        txt = part.get("text")
        if isinstance(txt, str) and txt.strip():
            chunks.append(txt.strip())
    return "\n\n".join(chunks).strip()


def _check_and_reserve_user_quota(user_tg_id: int) -> None:
    if user_tg_id in _INFLIGHT_AI_USERS:
        raise AIRateLimitError("Предыдущий вопрос ещё обрабатывается. Дождитесь ответа.")

    now_mono = time.monotonic()
    last = _USER_LAST_CALL.get(user_tg_id, 0.0)
    if config.AI_COOLDOWN_PER_USER_SECONDS > 0 and (now_mono - last) < config.AI_COOLDOWN_PER_USER_SECONDS:
        raise AIRateLimitError("Слишком частые запросы. Подождите пару секунд и повторите.")

    today_utc = datetime.datetime.now(datetime.timezone.utc).date()
    prev_day, prev_count = _USER_DAILY_COUNTS.get(user_tg_id, (today_utc, 0))
    if prev_day != today_utc:
        prev_count = 0
    if prev_count >= config.AI_DAILY_LIMIT_PER_USER:
        raise AIRateLimitError(
            f"Достигнут суточный лимит вопросов к ИИ ({config.AI_DAILY_LIMIT_PER_USER} в день). "
            f"Попробуйте завтра или откройте встроенную справку «📖 Как пользоваться приложением»."
        )

    _INFLIGHT_AI_USERS.add(user_tg_id)


def _record_user_usage(user_tg_id: int) -> None:
    now_mono = time.monotonic()
    _USER_LAST_CALL[user_tg_id] = now_mono
    today_utc = datetime.datetime.now(datetime.timezone.utc).date()
    prev_day, prev_count = _USER_DAILY_COUNTS.get(user_tg_id, (today_utc, 0))
    if prev_day != today_utc:
        prev_count = 0
    _USER_DAILY_COUNTS[user_tg_id] = (today_utc, prev_count + 1)


async def _call_gemini_once(
    client: httpx.AsyncClient,
    api_key: str,
    model_id: str,
    system_prompt: str,
    contents: list[dict[str, Any]],
    read_timeout: float,
) -> tuple[str, int | None, str | None]:
    """Perform one generateContent call. Returns (text, http_status, error_brief)."""
    url = f"{GEMINI_API_BASE}/models/{model_id}:generateContent"
    payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": contents,
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": MAX_OUTPUT_TOKENS,
        },
    }
    try:
        resp = await client.post(
            url,
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            json=payload,
            timeout=httpx.Timeout(connect=8.0, read=read_timeout, write=10.0, pool=8.0),
        )
    except httpx.TimeoutException as exc:
        return "", None, format_exc_brief(exc)
    except httpx.HTTPError as exc:
        return "", None, format_exc_brief(exc)

    if resp.status_code != 200:
        err_msg = f"HTTP {resp.status_code}"
        try:
            err_body = resp.json()
            detail = (err_body.get("error") or {}).get("message")
            if detail:
                err_msg = f"HTTP {resp.status_code}: {str(detail)[:180]}"
        except Exception:
            pass
        return "", resp.status_code, err_msg

    try:
        data = resp.json()
    except Exception as exc:
        return "", 200, format_exc_brief(exc)

    answer = extract_visible_gemini_text(data)
    if not answer:
        finish_reason = None
        cands = data.get("candidates") or []
        if cands:
            finish_reason = cands[0].get("finishReason")
        logger.warning("Gemini model %s returned empty visible text (finishReason=%s)", model_id, finish_reason)
        return "", 200, f"EmptyResponse(finishReason={finish_reason})"
    return answer, 200, None


async def ask_ai_assistant(
    user_tg_id: int,
    role: str,
    question: str,
    section: str | None = None,
    history: list[dict[str, str]] | None = None,
    notification_schedule: str | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> AIAnswerResult:
    """Answer a user question about Utility Meter Bot using Gemini Flash-Lite."""
    api_key = (config.GEMINI_API_KEY or "").strip()
    if not api_key:
        raise AIUnavailableError("AI-ассистент не настроен (не задан GEMINI_API_KEY).")

    clean_question = question.strip()
    if not clean_question:
        raise AIAssistantError("Введите вопрос о работе приложения.")

    _check_and_reserve_user_quota(user_tg_id)
    try:
        system_prompt = build_system_prompt(
            role=role,
            section=section,
            notification_schedule=notification_schedule,
        )

        contents: list[dict[str, Any]] = []
        for item in (history or [])[-MAX_HISTORY_MESSAGES:]:
            h_role = "model" if item.get("role") == "assistant" else "user"
            h_text = str(item.get("text") or "").strip()
            if h_text:
                contents.append({"role": h_role, "parts": [{"text": h_text[:2000]}]})
        contents.append({"role": "user", "parts": [{"text": clean_question}]})

        owns_client = http_client is None
        client = http_client or httpx.AsyncClient()
        try:
            chain = await resolve_model_chain(client, api_key)
            is_chain = len(chain) > 1
            read_timeout = float(config.AI_TIMEOUT_SECONDS)
            last_error = "Неизвестная ошибка Gemini API"

            for model_id in chain:
                attempts = 1 if is_chain else 2
                for attempt in range(attempts):
                    answer, status, err = await _call_gemini_once(
                        client=client,
                        api_key=api_key,
                        model_id=model_id,
                        system_prompt=system_prompt,
                        contents=contents,
                        read_timeout=read_timeout,
                    )
                    if answer:
                        _record_user_usage(user_tg_id)
                        return AIAnswerResult(answer=answer, model=model_id)

                    last_error = err or last_error
                    logger.warning(
                        "AI assistant attempt failed (model=%s, attempt=%d/%d): %s",
                        model_id, attempt + 1, attempts, last_error,
                    )

                    if status in (403, 404):
                        _set_cooldown(model_id, COOLDOWN_UNAVAILABLE_SECONDS)
                        break
                    if status in (429, 500, 502, 503, 504) or status is None:
                        _set_cooldown(model_id, COOLDOWN_TRANSIENT_SECONDS)
                        if attempt + 1 < attempts:
                            await asyncio.sleep(1.5)
                            continue
                        break
                    break

            raise AIUnavailableError(
                "AI-ассистент временно недоступен — попробуйте повторить вопрос через минуту "
                "или откройте раздел «📖 Как пользоваться приложением»."
            )
        finally:
            if owns_client:
                await client.aclose()
    finally:
        _INFLIGHT_AI_USERS.discard(user_tg_id)
