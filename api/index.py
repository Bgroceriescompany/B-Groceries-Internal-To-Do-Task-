"""Vercel ASGI entry point. Restore the public path after a function rewrite."""

import os
from urllib.parse import quote, unquote, unquote_to_bytes

os.environ["VERCEL"] = "1"
os.environ.setdefault("NODE_ENV", "production")

from backend.fastapi_app import app


class FunctionRewrite:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            query = scope.get("query_string", b"").split(b"&")
            forwarded = [
                part.partition(b"=")[2]
                for part in query
                if part.startswith(b"__kpi_path=")
            ]
            if forwarded:
                scope = dict(scope)
                scope["query_string"] = b"&".join(
                    part for part in query if not part.startswith(b"__kpi_path=")
                )
                if scope["path"].rstrip("/") in ("/api/index", "/api/index.py"):
                    path = "/" + unquote_to_bytes(forwarded[-1]).decode(
                        "utf-8", "replace"
                    )
                    if path == "/health" or path == "/api" or path.startswith("/api/"):
                        scope["raw_path"] = quote(path, safe="/%").encode("ascii")
                        scope["path"] = unquote(path)
        await self.app(scope, receive, send)


app.add_middleware(FunctionRewrite)
