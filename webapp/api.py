"""FastAPI application factory wiring all modular Web App routers with static cache-busting."""

from __future__ import annotations

import hashlib
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import config
from services.notifications import BackgroundTaskManager
from webapp.routers import admin, apartments, assistant, families, readings, tenants

STATIC_DIR = Path(__file__).resolve().parent / "static"
NO_CACHE_PATHS = frozenset({"/", "/index.html", "/app.js", "/style.css"})
MAX_JSON_BODY_BYTES = 1 * 1024 * 1024


def _asset_hash(filename: str) -> str:
    path = STATIC_DIR / filename
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()[:10]
    except OSError:
        return "0"


def render_index_html() -> str:
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    css_v = _asset_hash("style.css")
    js_v = _asset_hash("app.js")
    html = html.replace('href="/style.css"', f'href="/style.css?v={css_v}"')
    html = html.replace('src="/app.js"', f'src="/app.js?v={js_v}"')
    return html


class _BodyTooLargeError(Exception):
    pass


class RequestBodyLimitMiddleware:
    """SEC-02 & BUG-03: enforce request body size limits for both Content-Length and chunked bodies."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http" or scope.get("method") not in ("POST", "PUT", "PATCH"):
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_photo = path.endswith("/photo")
        limit = (config.MAX_PHOTO_BYTES + 1024 * 1024) if is_photo else MAX_JSON_BODY_BYTES
        msg = (
            "Файл превышает максимально допустимый размер 10 МБ"
            if is_photo
            else "Размер тела запроса превышает допустимый лимит"
        )

        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        raw_cl = headers.get(b"content-length")
        if raw_cl is not None:
            try:
                cl_val = int(raw_cl.decode("ascii"))
                if cl_val < 0:
                    raise ValueError
            except (UnicodeDecodeError, ValueError):
                resp = JSONResponse(status_code=400, content={"detail": "Некорректный заголовок Content-Length"})
                await resp(scope, receive, send)
                return
            if cl_val > limit:
                resp = JSONResponse(status_code=413, content={"detail": msg})
                await resp(scope, receive, send)
                return

        received_bytes = 0
        response_started = False

        async def limited_receive():
            nonlocal received_bytes
            message = await receive()
            if message["type"] == "http.request":
                body = message.get("body", b"")
                received_bytes += len(body)
                if received_bytes > limit:
                    raise _BodyTooLargeError()
            return message

        async def tracked_send(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracked_send)
        except _BodyTooLargeError:
            if not response_started:
                resp = JSONResponse(status_code=413, content={"detail": msg})
                await resp(scope, receive, send)


def create_web_app(
    bot,
    bg_tasks: BackgroundTaskManager | None = None,
    bot_username: str | None = None,
) -> FastAPI:
    app = FastAPI(
        title="Utility Meter Web App",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.bot = bot
    app.state.bg_tasks = bg_tasks or BackgroundTaskManager()
    app.state.bot_username = (bot_username if bot_username is not None else config.BOT_USERNAME).lstrip("@")

    app.add_middleware(RequestBodyLimitMiddleware)

    @app.middleware("http")
    async def disable_static_cache(request: Request, call_next):
        response = await call_next(request)
        if request.url.path in NO_CACHE_PATHS:
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
            response.headers["Pragma"] = "no-cache"
            response.headers["Expires"] = "0"
        return response

    app.include_router(apartments.router)
    app.include_router(readings.router)
    app.include_router(tenants.router)
    app.include_router(families.router)
    app.include_router(admin.router)
    app.include_router(assistant.router)

    @app.get("/", include_in_schema=False)
    @app.get("/index.html", include_in_schema=False)
    async def serve_index() -> HTMLResponse:
        return HTMLResponse(
            content=render_index_html(),
            headers={
                "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                "Pragma": "no-cache",
                "Expires": "0",
            },
        )

    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")
    return app
