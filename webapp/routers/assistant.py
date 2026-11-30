"""AI Help Assistant endpoint backed by Gemini Flash-Lite and local Markdown knowledge base."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

import config
from database import crud
from services.access import get_accessible_apartments
from services.ai_assistant import (
    AIAssistantError,
    AIRateLimitError,
    AIUnavailableError,
    ask_ai_assistant,
    is_ai_enabled,
)
from webapp.auth import WebAppUser, get_current_user
from webapp.schemas import AssistantAskBody

router = APIRouter()


async def _resolve_user_schedule_label(user: WebAppUser) -> str:
    tz_offset = config.DEFAULT_TIMEZONE_OFFSET
    hour = config.DEFAULT_NOTIFICATION_HOUR
    minute = config.DEFAULT_NOTIFICATION_MINUTE

    fam_id = user.family_id
    if not fam_id:
        apts = await get_accessible_apartments(user.telegram_id)
        if apts:
            fam_id = apts[0].family_id
    if fam_id:
        fam = await crud.get_family(fam_id)
        if fam is not None:
            tz_offset = int(getattr(fam, "timezone_offset", tz_offset))
            hour = int(getattr(fam, "notification_hour", hour))
            minute = int(getattr(fam, "notification_minute", minute))

    sign = "+" if tz_offset >= 0 else ""
    return f"{hour:02d}:{minute:02d} (UTC{sign}{tz_offset})"


@router.post("/api/assistant/ask")
async def api_assistant_ask(
    body: AssistantAskBody,
    user: WebAppUser = Depends(get_current_user),
):
    if not is_ai_enabled():
        raise HTTPException(503, "AI-ассистент не настроен")

    question = body.question.strip()
    if not question:
        raise HTTPException(400, "Введите вопрос о работе приложения")

    schedule_label = await _resolve_user_schedule_label(user)
    history_payload = [{"role": item.role, "text": item.text} for item in body.history]

    try:
        res = await ask_ai_assistant(
            user_tg_id=user.telegram_id,
            role=user.role,
            question=question,
            section=body.section,
            history=history_payload,
            notification_schedule=schedule_label,
        )
    except AIRateLimitError as exc:
        raise HTTPException(429, str(exc))
    except AIUnavailableError as exc:
        raise HTTPException(502, str(exc))
    except AIAssistantError as exc:
        raise HTTPException(400, str(exc))

    return {
        "ok": True,
        "answer": res.answer,
        "model": res.model,
    }
