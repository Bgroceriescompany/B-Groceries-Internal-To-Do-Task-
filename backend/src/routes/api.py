import asyncio
import json
import logging
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path

import psycopg
import socketio
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from swagger_ui_bundle import swagger_ui_path

from ..config.settings import ROOT
from ..controllers.dispatch import process
from ..jobs.maintenance import maintenance
from ..middleware.http import policies
from ..repositories import replica
from ..services.security import secret
from ..sockets.notifications import sio
from ..types.context import Context
from ..utils.serialization import encode
from ..validators.fields import ApiError, require


async def reminders():
    while True:
        await asyncio.sleep(60)
        try:
            await run_in_threadpool(maintenance, True)
        except Exception:
            logging.warning("Reminder check failed")


@asynccontextmanager
async def lifespan(app):
    secret()
    replica.validate()
    task = (
        asyncio.create_task(reminders())
        if os.getenv("LOCAL_DUE_REMINDERS") == "1"
        else None
    )
    try:
        yield
    finally:
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await sio.shutdown()


app = FastAPI(
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    redirect_slashes=False,
)

app.middleware("http")(policies)


def cookie(response, value):
    token, age = value
    opts = dict(
        httponly=True,
        secure=os.getenv("NODE_ENV") == "production",
        samesite="strict",
        path="/api/auth",
    )
    if token:
        response.set_cookie("refresh", token, max_age=age, **opts)
    else:
        secure = "; Secure" if opts["secure"] else ""
        response.headers.append(
            "Set-Cookie",
            "refresh=; Path=/api/auth; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Strict"
            + secure,
        )


@app.exception_handler(ApiError)
async def api_error(request, error):
    response = JSONResponse({"message": error.message}, error.status)
    if error.clear:
        cookie(response, ("", 0))
    return response


async def payload(request):
    if request.method not in ("POST", "PUT", "PATCH"):
        return {}, None
    mime = request.headers.get("content-type", "").split(";")[0].lower()
    multipart = mime == "multipart/form-data"
    limit = (4 if os.getenv("VERCEL") == "1" else 10) * 1024 * 1024
    max_body = limit + 1024 * 1024 if multipart else 1024 * 1024
    data = bytearray()
    async for chunk in request.stream():
        require(len(data) + len(chunk) <= max_body, 413, "Request too large")
        data.extend(chunk)
    if multipart:

        async def receive():
            return {"type": "http.request", "body": bytes(data), "more_body": False}

        async with Request(request.scope, receive).form(
            max_files=1, max_fields=5
        ) as form:
            f = form.get("file")
            require(
                not any(
                    isinstance(v, UploadFile) and k != "file"
                    for k, v in form.multi_items()
                ),
                400,
                "Invalid attachment upload",
            )
            upload = None
            if f is not None:
                require(isinstance(f, UploadFile))
                content = await f.read(limit + 1)
                require(
                    len(content) <= limit, 413, f"File exceeds {limit // 1024**2} MB"
                )
                upload = (f.filename or "attachment", f.content_type, content)
            try:
                b = json.loads(form.get("task", "{}"))
            except (TypeError, ValueError):
                raise ApiError(400, "The task field must contain valid JSON") from None
            require(isinstance(b, dict))
            return b, upload
    try:
        b = json.loads(data) if data and mime == "application/json" else {}
    except ValueError:
        raise ApiError(400, "Invalid JSON") from None
    require(isinstance(b, dict))
    return b, None


def endpoint(path):
    async def handle(request: Request):
        b, file = await payload(request)
        ctx = Context(request, path, b, file)
        try:
            try:
                result = await run_in_threadpool(process, ctx)
            except BaseException:
                for target in ctx.created_files:
                    target.unlink(missing_ok=True)
                raise
        except psycopg.errors.UniqueViolation:
            raise ApiError(409, "Record already exists") from None
        except psycopg.errors.ForeignKeyViolation:
            raise ApiError(400, "Referenced record does not exist") from None
        except (psycopg.OperationalError, TimeoutError):
            if path == "/health":
                return JSONResponse({"status": "unavailable"}, 503)
            raise ApiError(503, "Service unavailable") from None
        for event, value in ctx.events:
            if event == "notification":
                await sio.emit("notification", value[1], room=value[0])
            elif event == "disconnect":
                for sid, _ in list(sio.manager.get_participants("/", value)):
                    await sio.disconnect(sid)
            else:
                await run_in_threadpool(value)
        response = (
            result
            if isinstance(result, Response)
            else JSONResponse(encode(result), ctx.status)
        )
        if ctx.cookie:
            cookie(response, ctx.cookie)
        return response

    return handle


def register(path, handler, methods, name):
    app.add_api_route(path, handler, methods=methods, name=name)
    route = app.router.routes[-1]
    route.path_regex = re.compile(
        route.path_regex.pattern.removesuffix("$").rstrip("/") + "/?$", re.I
    )


for method, path, summary, *_ in json.loads((ROOT / "http_routes.json").read_text()):
    register(
        "/api" + path,
        endpoint(path),
        ["GET", "HEAD"] if method == "get" else [method.upper()],
        summary,
    )
for path, target in (
    ("/health", "/health"),
    ("/api/health", "/health"),
    ("/api/maintenance", "/maintenance"),
):
    register(path, endpoint(target), ["GET", "HEAD"], target)


@app.get("/api/openapi.json")
def schema():
    return FileResponse(ROOT / "openapi.json", media_type="application/json")


@app.get("/api/docs")
def docs_redirect():
    return RedirectResponse("/api/docs/", 301)


@app.get("/api/docs/")
def docs():
    from fastapi.responses import HTMLResponse

    return HTMLResponse(
        '<!doctype html><title>Bgroceries API</title><link rel="stylesheet" href="swagger-ui.css"><div id="swagger-ui"></div><script src="swagger-ui-bundle.js"></script><script src="swagger-ui-init.js"></script>'
    )


@app.get("/api/docs/{asset}")
def docs_asset(asset: str):
    if asset == "swagger-ui-init.js":
        return Response(
            'SwaggerUIBundle({url:"/api/openapi.json",dom_id:"#swagger-ui"})',
            media_type="application/javascript",
        )
    require(
        asset in ("swagger-ui.css", "swagger-ui-bundle.js", "favicon-32x32.png"),
        404,
        "Not found",
    )
    return FileResponse(Path(swagger_ui_path) / asset)


app.mount("/socket.io", socketio.ASGIApp(sio, socketio_path=None))


@app.exception_handler(Exception)
async def internal_error(request, error):
    logging.error("Request failed (%s)", type(error).__name__)
    return JSONResponse({"message": "Unexpected server error"}, 500)


@app.exception_handler(404)
async def missing(request, error):
    return JSONResponse({"message": "Not found"}, 404)
