"""Measure the Python API against the disposable data created by benchmark-api.mjs."""

import sys
import time
import statistics
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fastapi.testclient import TestClient
import psycopg
from src.routes.api import app
from src.middleware.http import windows
from src.repositories.database import pool, one
from src.services.security import signed


def token(email):
    with pool().connection() as db:
        user = one(db, 'SELECT * FROM "User" WHERE email=%s', (email,))
        session = one(db, 'SELECT * FROM "Session" WHERE "userId"=%s', (user["id"],))
        return signed(SimpleNamespace(db=db), user, session, "benchmark")["accessToken"]


def run():
    manager, director = token("synthetic@test.local"), token("audit@test.local")
    paths = {
        "session": ["auth/session"],
        "tasks": ["tasks"],
        "approvals": ["approvals"],
        "dashboard": ["dashboards"],
        "departments": ["departments"],
        "users": ["users"],
        "notifications": ["notifications?includeCounts=1"],
        "activity": ["auth/activity"],
        "audit": ["audit"],
        "report": ["reports/preview?module=tasks&page=2&limit=20"],
    }
    paths["board"] = (
        ["tasks/board?limit=10"]
        if "--board" in sys.argv
        else [
            "tasks?limit=10&status=" + s
            for s in ("TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED")
        ]
    )
    original = psycopg.Connection.execute
    delay = 0.05 if "--delay-50ms" in sys.argv else 0
    count = 0

    def measured(conn, *args, **kwargs):
        nonlocal count
        count += 1
        result = original(conn, *args, **kwargs)
        if delay:
            time.sleep(delay)
        return result

    with (
        TestClient(app) as client,
        patch.object(psycopg.Connection, "execute", measured),
    ):
        for name, urls in paths.items():
            samples = []
            for i in range(7 if delay else 17):
                windows.clear()
                count = 0
                start = time.perf_counter()
                for url in urls:
                    method = "POST" if url == "auth/activity" else "GET"
                    r = client.request(
                        method,
                        "/api/" + url,
                        headers={
                            "Authorization": "Bearer "
                            + (director if name == "audit" else manager)
                        },
                    )
                    r.raise_for_status()
                if i >= 2:
                    samples.append(1000 * (time.perf_counter() - start))
            print(
                f"{name}: p50={statistics.median(samples):.1f}ms p95={sorted(samples)[int(0.95 * len(samples))]:.1f}ms SQL calls={count}"
            )


if __name__ == "__main__":
    run()
