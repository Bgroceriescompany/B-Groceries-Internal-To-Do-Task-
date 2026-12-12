import logging
import os
from time import monotonic
from urllib.parse import urlsplit

from fastapi.responses import JSONResponse, Response


def origin_allowed(origin, host):
    if not origin:
        return True

    def normalized(value):
        try:
            u = urlsplit(value.strip())
            if (
                u.scheme not in ("http", "https")
                or not u.hostname
                or u.username
                or u.password
                or u.path not in ("", "/")
                or u.query
                or u.fragment
            ):
                return None
            return (
                u.scheme,
                u.hostname,
                u.port or (443 if u.scheme == "https" else 80),
            )
        except ValueError:
            return None

    key = normalized(origin)
    allowed = os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",")
    if os.getenv("VERCEL") == "1":
        allowed += [
            "https://" + h
            for h in (
                host,
                *[
                    os.getenv(k)
                    for k in (
                        "VERCEL_URL",
                        "VERCEL_BRANCH_URL",
                        "VERCEL_PROJECT_PRODUCTION_URL",
                    )
                ],
            )
            if h
        ]
    return bool(key and any(normalized(v) == key for v in allowed))


windows = {}
last_cleanup = 0


def limited(key, seconds, limit):
    global last_cleanup
    t = monotonic()
    if t - last_cleanup >= 60:
        for k in [k for k, (end, _) in windows.items() if end <= t]:
            del windows[k]
        last_cleanup = t
    end, n = windows.get(key, (0, 0))
    if t >= end:
        end, n = t + seconds, 0
    windows[key] = (end, n + 1)
    return n >= limit


async def policies(request, call_next):
    origin = request.headers.get("origin")
    allowed = origin_allowed(origin, request.headers.get("host"))
    ip = request.client.host if request.client else "local"
    path = request.url.path.lower().rstrip("/")
    if request.method == "OPTIONS" and allowed:
        response = Response(
            status_code=204,
            headers={
                "Access-Control-Allow-Methods": "GET,HEAD,PUT,PATCH,POST,DELETE",
                "Access-Control-Allow-Headers": request.headers.get(
                    "access-control-request-headers", ""
                ),
            },
        )
    elif limited(("api", ip), 60, 300) or (
        path == "/api/auth/login"
        and request.method == "POST"
        and limited(("login", ip), 900, 20)
    ):
        response = Response("Too many requests, please try again later.", 429)
    elif request.method not in ("GET", "HEAD", "OPTIONS") and not allowed:
        response = JSONResponse({"message": "Origin is not allowed"}, 403)
    else:
        started = monotonic()
        response = await call_next(request)
        route = request.scope.get("route")
        logging.getLogger("uvicorn.error").info(
            "API %s %s %d %.1fms",
            request.method,
            getattr(route, "path", "(middleware)"),
            response.status_code,
            1000 * (monotonic() - started),
        )
    if allowed and origin:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers.append("Vary", "Origin")
    if path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Strict-Transport-Security"] = (
        "max-age=31536000; includeSubDomains"
    )
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'self'"
    )
    return response
