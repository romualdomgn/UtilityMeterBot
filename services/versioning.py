"""Automatic app version & release date tracking based on SHA-256 and mtime of all project .py files."""

from __future__ import annotations

import datetime
import hashlib
import json
import logging
import os
from pathlib import Path

import config

logger = logging.getLogger(__name__)

VERSION_PREFIX = "1.5"
DEFAULT_INITIAL_BUILD = 8
STATE_FILENAME = ".version_state.json"

EXCLUDED_DIRS = frozenset({
    "__pycache__",
    ".git",
    ".pytest_cache",
    ".venv",
    "venv",
    "env",
    "data",
    "backups",
    "exports",
    "node_modules",
})

_CACHED_VERSION_INFO: dict | None = None


def _get_project_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _resolve_state_file(project_root: Path, explicit_path: Path | None = None) -> Path:
    if explicit_path is not None:
        return explicit_path
    candidate = project_root / STATE_FILENAME
    if candidate.is_dir():
        # Guard against accidental Docker single-file bind-mount directory creation
        fallback_dir = project_root / "data"
        fallback_dir.mkdir(parents=True, exist_ok=True)
        return fallback_dir / STATE_FILENAME
    return candidate


def _iter_python_files(project_root: Path) -> list[Path]:
    result: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(project_root):
        dirnames[:] = sorted(d for d in dirnames if d not in EXCLUDED_DIRS)
        for fname in sorted(filenames):
            if fname.endswith(".py"):
                result.append(Path(dirpath) / fname)
    result.sort(key=lambda p: p.relative_to(project_root).as_posix())
    return result


def compute_py_files_fingerprint(
    project_root: Path,
    tz: datetime.tzinfo | None = None,
) -> tuple[str, str]:
    """Return (sha256_hex, latest_mtime_dd_mm_yyyy) across all project .py files."""
    hasher = hashlib.sha256()
    latest_mtime: float | None = None
    tz_info = tz or getattr(config, "BOT_TZ", datetime.timezone(datetime.timedelta(hours=5)))

    for py_path in _iter_python_files(project_root):
        rel_posix = py_path.relative_to(project_root).as_posix()
        try:
            st = py_path.stat()
            content = py_path.read_bytes()
        except OSError:
            continue
        hasher.update(rel_posix.encode("utf-8"))
        hasher.update(b"\0")
        hasher.update(content)
        hasher.update(b"\0")
        if latest_mtime is None or st.st_mtime > latest_mtime:
            latest_mtime = st.st_mtime

    if latest_mtime is not None:
        dt = datetime.datetime.fromtimestamp(latest_mtime, tz=tz_info)
    else:
        dt = datetime.datetime.now(tz=tz_info)
    return hasher.hexdigest(), dt.strftime("%d.%m.%Y")


def format_version_info(build: int, date_str: str, digest: str) -> dict:
    version_str = f"{VERSION_PREFIX}.{build}"
    return {
        "hash": digest,
        "build": build,
        "version": version_str,
        "date": date_str,
        "label": f"Last update {date_str}, ver.{version_str}",
    }


def compute_project_version(
    project_root: Path | None = None,
    state_file: Path | None = None,
    tz: datetime.tzinfo | None = None,
    persist: bool = True,
) -> dict:
    """Compute SHA-256 of all .py files, compare with .version_state.json, bump build on change."""
    root = project_root or _get_project_root()
    target_state = _resolve_state_file(root, state_file)
    cur_hash, mtime_date = compute_py_files_fingerprint(root, tz=tz)

    prev_data: dict | None = None
    if target_state.is_file():
        try:
            raw = target_state.read_text(encoding="utf-8").strip()
            if raw:
                parsed = json.loads(raw)
                if isinstance(parsed, dict):
                    prev_data = parsed
        except Exception as exc:
            logger.warning("Failed to read %s: %s", target_state, exc)

    if prev_data is not None:
        prev_hash = str(prev_data.get("hash") or "")
        prev_date = str(prev_data.get("date") or "").strip()
        try:
            prev_build = int(prev_data.get("build"))
        except (TypeError, ValueError):
            prev_build = None

        if prev_hash == cur_hash and prev_build is not None and prev_build >= 0 and prev_date:
            return format_version_info(prev_build, prev_date, cur_hash)

        next_build = (prev_build + 1) if (prev_build is not None and prev_build >= 0) else DEFAULT_INITIAL_BUILD
        next_date = mtime_date
    else:
        next_build = DEFAULT_INITIAL_BUILD
        next_date = mtime_date

    payload = {"hash": cur_hash, "build": next_build, "date": next_date}
    if persist:
        try:
            target_state.parent.mkdir(parents=True, exist_ok=True)
            # Direct write (not os.replace) so single-file Docker bind mounts work without EBUSY/EXDEV
            target_state.write_text(
                json.dumps(payload, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
        except OSError as exc:
            logger.warning("Failed to persist %s: %s", target_state, exc)

    return format_version_info(next_build, next_date, cur_hash)


def refresh_version_info() -> dict:
    """Recompute and cache version info (called once on bot startup)."""
    global _CACHED_VERSION_INFO
    persist = "PYTEST_CURRENT_TEST" not in os.environ
    info = compute_project_version(persist=persist)
    _CACHED_VERSION_INFO = info
    logger.info("Application version: %s", info["label"])
    return info


def get_version_info() -> dict:
    """Return cached process version info, computing it on first access."""
    global _CACHED_VERSION_INFO
    if _CACHED_VERSION_INFO is None:
        return refresh_version_info()
    return _CACHED_VERSION_INFO
