"""Application configuration — loads .env and exposes typed settings."""

from __future__ import annotations

import datetime
import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"

load_dotenv(ENV_FILE)


def _normalize_webapp_url(raw: str | None) -> str:
    url = (raw or "").strip().rstrip("/")
    if url and not url.startswith(("http://", "https://")):
        url = f"https://{url}"
    return url


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _clean_secret(raw: str | None) -> str:
    """Strip whitespace and reject obvious placeholder values from .env."""
    val = (raw or "").strip()
    if not val:
        return ""
    low = val.lower()
    if set(val) <= {"*", "x", "X", ".", "-"}:
        return ""
    if low in ("your_key_here", "your_api_key", "changeme", "none", "null", "sk-..."):
        return ""
    if low.startswith("your_") or low.endswith("_here"):
        return ""
    return val


# ── Telegram & Web App ────────────────────────────────────────────────
TELEGRAM_BOT_TOKEN: str = (
    os.getenv("TELEGRAM_BOT_TOKEN")
    or os.getenv("BOT_TOKEN")
    or ""
).strip()

WEBAPP_URL: str = _normalize_webapp_url(os.getenv("WEBAPP_URL"))
WEBAPP_HOST: str = os.getenv("WEBAPP_HOST", "0.0.0.0")
WEBAPP_PORT: int = int(os.getenv("WEBAPP_PORT", "8000"))
INIT_DATA_MAX_AGE_SECONDS: int = int(os.getenv("INIT_DATA_MAX_AGE_SECONDS", str(24 * 3600)))
INIT_DATA_MAX_FUTURE_SKEW_SECONDS: int = int(os.getenv("INIT_DATA_MAX_FUTURE_SKEW_SECONDS", "300"))
ADMIN_TELEGRAM_ID: int = int(os.getenv("ADMIN_TELEGRAM_ID", "0") or "0")
DROP_PENDING_UPDATES: bool = _env_bool("DROP_PENDING_UPDATES", default=False)
REPOSITORY: str = (os.getenv("REPOSITORY") or "").strip()
TG_USERNAME: str = (os.getenv("TgUserName") or os.getenv("TG_USERNAME") or "").strip()
BOT_USERNAME: str = ""

# ── Database ──────────────────────────────────────────────────────────
DATABASE_URL: str = os.getenv(
    "DATABASE_URL",
    f"sqlite+aiosqlite:///{BASE_DIR / 'data' / 'utility_meter.db'}",
)
SQLITE_BUSY_TIMEOUT_MS: int = int(os.getenv("SQLITE_BUSY_TIMEOUT_MS", "5000"))

# ── Timezone (default fallback; per-family timezone & time are stored in SQLite) ─
DEFAULT_TIMEZONE_OFFSET: int = 5
DEFAULT_NOTIFICATION_HOUR: int = 15
DEFAULT_NOTIFICATION_MINUTE: int = 0
BOT_TZ: datetime.timezone = datetime.timezone(datetime.timedelta(hours=DEFAULT_TIMEZONE_OFFSET))


def local_today() -> datetime.date:
    """Unified application date in configured bot timezone."""
    return datetime.datetime.now(BOT_TZ).date()


def local_now() -> datetime.datetime:
    """Unified application datetime in configured bot timezone."""
    return datetime.datetime.now(BOT_TZ)


# ── Paths & Retention ─────────────────────────────────────────────────
DATA_DIR = BASE_DIR / "data"
BACKUP_DIR = DATA_DIR / "backups"
EXPORT_DIR = DATA_DIR / "exports"
PHOTOS_DIR = DATA_DIR / "photos"
BACKUP_RETENTION_DAYS: int = int(os.getenv("BACKUP_RETENTION_DAYS", "60"))
PHOTO_RETENTION_DAYS: int = int(os.getenv("PHOTO_RETENTION_DAYS", "30"))
MAX_PHOTO_BYTES: int = 10 * 1024 * 1024

# ── AI Assistant (Google Gemini Flash-Lite) ──────────────────────────
GEMINI_API_KEY: str = _clean_secret(os.getenv("GEMINI_API_KEY"))
GEMINI_MODELS: str = (os.getenv("GEMINI_MODELS") or "auto_lite").strip() or "auto_lite"
AI_TIMEOUT_SECONDS: int = max(5, min(60, int(os.getenv("AI_TIMEOUT_SECONDS", "20"))))
AI_MODEL_CACHE_TTL_SECONDS: int = max(60, int(os.getenv("AI_MODEL_CACHE_TTL_SECONDS", "21600")))
AI_DAILY_LIMIT_PER_USER: int = max(1, int(os.getenv("AI_DAILY_LIMIT_PER_USER", "30")))
AI_COOLDOWN_PER_USER_SECONDS: float = max(0.0, float(os.getenv("AI_COOLDOWN_PER_USER_SECONDS", "3")))
AI_KNOWLEDGE_DIR: Path = BASE_DIR / "ai_knowledge"
AI_SOUL_FILE: Path = AI_KNOWLEDGE_DIR / "soul.md"
AI_KNOWLEDGE_FILE: Path = AI_KNOWLEDGE_DIR / "knowledge_base.md"

for _d in (DATA_DIR, BACKUP_DIR, EXPORT_DIR):
    _d.mkdir(parents=True, exist_ok=True)
