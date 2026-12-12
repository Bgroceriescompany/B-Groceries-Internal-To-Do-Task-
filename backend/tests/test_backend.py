import json
import os
import secrets
import unittest
from datetime import timedelta
from unittest.mock import patch
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import uuid4

import psycopg
from psycopg import sql
from fastapi.testclient import TestClient

from src.routes import api
from src.jobs import maintenance as jobs
from src.middleware.http import origin_allowed, windows
from src.config.settings import ROOT, connection_settings
from src.repositories.database import insert, pool
from src.utils.dates import now
from src.modules.reports import TITLES
from src.services.security import HASHER
from src.modules.tasks import metrics
from manage import migrate, seed


class Contracts(unittest.TestCase):
    def test_neon_connection_settings_keep_tls_and_schema(self):
        with patch("src.config.settings.certifi.where", return_value="/Test Path/ca.pem"):
            url, schema = connection_settings(
                "postgresql://user@ep-test.example.neon.tech/app"
                "?sslmode=verify-full&schema=bgroceries&channel_binding=require"
            )
        self.assertEqual(schema, "bgroceries")
        self.assertIn("sslrootcert=%2FTest%20Path%2Fca.pem", url)
        self.assertIn("channel_binding=require", url)
        self.assertNotIn("schema=", url)

    def test_every_documented_operation_is_registered(self):
        spec = json.loads((ROOT / "openapi.json").read_text())
        routes = {
            (r.path, m.lower())
            for r in api.app.routes
            if hasattr(r, "methods")
            for m in r.methods
        }
        for path, verbs in spec["paths"].items():
            for verb in verbs:
                self.assertIn(("/api" + path, verb), routes)

    def test_due_and_weighted_scores(self):
        t = now()
        data = [
            dict(status="COMPLETED", weight=2, dueAt=t, completedAt=t),
            dict(
                status="IN_REVIEW",
                weight=1,
                dueAt=t - timedelta(days=1),
                completedAt=None,
            ),
        ]
        self.assertEqual(
            metrics(data),
            dict(
                total=2,
                completed=1,
                inReview=1,
                overdue=1,
                completionRate=50,
                onTimeRate=100,
                weightedScore=67,
            ),
        )

    def test_origins(self):
        with patch.dict(
            os.environ, {"CORS_ORIGINS": "https://staff.example", "VERCEL": "1"}
        ):
            self.assertTrue(
                origin_allowed("https://preview.example", "preview.example")
            )
            self.assertFalse(
                origin_allowed("https://other.example", "preview.example")
            )
            self.assertFalse(
                origin_allowed("https://staff.example/path", "staff.example")
            )


@unittest.skipUnless(
    os.getenv("INTEGRATION_TEST") == "1", "requires isolated PostgreSQL database"
)
class DatabaseFlows(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = urlsplit(os.environ["DATABASE_URL"])
        if not url.path.endswith("_test"):
            raise RuntimeError("Use a dedicated test database")
        schema = "fastapi_test_" + uuid4().hex
        settings = dict(parse_qsl(url.query), schema=schema)
        env = patch.dict(
            os.environ,
            dict(
                DATABASE_URL=urlunsplit(url._replace(query=urlencode(settings))),
                JWT_SECRET=secrets.token_hex(32),
                SEED_PASSWORD=secrets.token_urlsafe(22),
                SEED_EMAIL="admin@integration.local",
                SMTP_HOST="",
                TELEGRAM_BOT_TOKEN="",
                READ_REPLICA_ENABLED="false",
                VERCEL="0",
            ),
        )
        env.start()
        cls.addClassCleanup(env.stop)

        def cleanup():
            pool().close()
            pool.cache_clear()
            with psycopg.connect(
                connection_settings(os.environ["DATABASE_URL"])[0]
            ) as db:
                db.execute(
                    sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema))
                )

        cls.addClassCleanup(cleanup)
        migrate()
        with pool().connection() as db:
            expected = len(
                list((ROOT / "prisma" / "migrations").glob("*/migration.sql"))
            )
            if (
                db.execute('SELECT count(*) AS n FROM "_prisma_migrations"').fetchone()[
                    "n"
                ]
                != expected
            ):
                raise AssertionError(
                    "Migration history must be written in the selected schema"
                )
        migrate()
        seed()
        seed()
        cls.client = TestClient(api.app)
        cls.client.__enter__()
        cls.addClassCleanup(cls.client.__exit__, None, None, None)
        cls.pw = os.environ["SEED_PASSWORD"]
        with pool().connection() as db:
            cls.dept = db.execute('SELECT id FROM "Department"').fetchone()["id"]
            cls.second = insert(db, "Department", name="Other")["id"]
            for role, dep in (
                ("MANAGER", cls.dept),
                ("EMPLOYEE", cls.dept),
                ("DIRECTOR", cls.second),
            ):
                insert(
                    db,
                    "User",
                    email=role.lower() + "@integration.local",
                    name=role,
                    role=role,
                    departmentId=dep,
                    passwordHash=HASHER.hash(cls.pw),
                )

    def setUp(self):
        windows.clear()

    def login(self, role="admin"):
        r = self.client.post(
            "/api/auth/login",
            json={"email": role + "@integration.local", "password": self.pw},
        )
        self.assertEqual(r.status_code, 200, r.text)
        return {"Authorization": "Bearer " + r.json()["accessToken"]}, r.json()["user"]

    def test_permissions_accounts_and_password_revocation(self):
        admin, _ = self.login()
        mgr, _ = self.login("manager")
        url = "/api/users"
        r = self.client.post(
            url,
            headers=admin,
            json=dict(
                name="New member",
                role="EMPLOYEE",
                email="new@integration.local",
                departmentId=str(self.second),
            ),
        )
        self.assertEqual(r.status_code, 201)
        member = r.json()
        login = self.client.post(
            "/api/auth/login",
            json={"email": member["email"], "password": member["temporaryPassword"]},
        ).json()
        h = {"Authorization": "Bearer " + login["accessToken"]}
        self.assertEqual(self.client.get("/api/tasks", headers=h).status_code, 403)
        self.assertEqual(
            self.client.patch(
                url + "/" + member["id"], headers=mgr, json={"position": "Clerk"}
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch(
                url + "/" + member["id"], headers=admin, json={"active": False}
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=h).status_code, 401)

    def test_rotation_idle_expiry_and_reuse(self):
        headers, _ = self.login()
        original = self.client.cookies.get("refresh")
        rotated = self.client.post("/api/auth/refresh")
        self.assertEqual(rotated.status_code, 200)
        self.client.cookies.clear()
        retry = self.client.post(
            "/api/auth/refresh", headers={"Cookie": "refresh=" + original}
        )
        self.assertEqual(retry.status_code, 401)
        self.assertIn("Expires=Thu, 01 Jan 1970", retry.headers["set-cookie"])
        self.assertEqual(
            self.client.get("/api/auth/session", headers=headers).status_code, 401
        )
        headers, _ = self.login()
        setting = self.client.patch(
            "/api/auth/session", headers=headers, json={"idleTimeoutMinutes": 1}
        ).json()
        with pool().connection() as db:
            db.execute(
                'UPDATE "Session" SET "lastActivityAt"=%s WHERE "familyId"=%s',
                (now() - timedelta(minutes=2), setting["session"]["id"]),
            )
        self.assertEqual(
            self.client.post(
                "/api/auth/activity", headers=headers, json={}
            ).status_code,
            401,
        )

    def test_socket_auth_notification_and_logout(self):
        admin, _ = self.login()
        member, user = self.login("employee")
        with self.client.websocket_connect(
            "/socket.io/?EIO=4&transport=websocket",
            headers={"Upgrade": "websocket", "Connection": "Upgrade"},
        ) as ws:
            self.assertTrue(ws.receive_text().startswith("0"))
            ws.send_text("40" + json.dumps({"token": member["Authorization"][7:]}))
            self.assertTrue(ws.receive_text().startswith("40"))
            r = self.client.post(
                "/api/tasks",
                headers=admin,
                json=dict(
                    title="Socket assignment",
                    assigneeId=user["id"],
                    departmentId=str(self.dept),
                    dueAt=(now() + timedelta(days=20)).isoformat() + "Z",
                ),
            )
            self.assertEqual(r.status_code, 201)
            packet = ws.receive_text()
            self.assertTrue(packet.startswith("42"))
            name, notification = json.loads(packet[2:])
            self.assertEqual(
                (name, notification["taskId"]), ("notification", r.json()["id"])
            )
            self.client.post("/api/auth/logout", headers=member)
            self.assertEqual(ws.receive_text(), "41")

    def test_password_change_and_report_source_permissions(self):
        admin, _ = self.login()
        employee, _ = self.login("employee")
        r = self.client.post(
            "/api/users",
            headers=admin,
            json=dict(
                name="Temporary",
                role="EMPLOYEE",
                email="temporary@integration.local",
                departmentId=str(self.dept),
            ),
        )
        self.assertEqual(r.status_code, 201)
        temp = r.json()["temporaryPassword"]
        login = self.client.post(
            "/api/auth/login",
            json={"email": "temporary@integration.local", "password": temp},
        ).json()
        h = {"Authorization": "Bearer " + login["accessToken"]}
        self.assertEqual(
            self.client.post(
                "/api/auth/password",
                headers=h,
                json={
                    "currentPassword": temp,
                    "newPassword": self.pw,
                    "confirmPassword": self.pw,
                },
            ).status_code,
            200,
        )
        self.assertEqual(self.client.get("/api/auth/me", headers=h).status_code, 401)
        self.assertFalse(
            self.client.post(
                "/api/auth/login",
                json={"email": "temporary@integration.local", "password": self.pw},
            ).json()["user"]["mustChangePassword"]
        )
        self.assertEqual(
            self.client.get(
                "/api/reports/preview?module=audit", headers=employee
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                "/api/reports/preview?module=roles", headers=employee
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post("/api/tasks", headers=employee, json={}).status_code, 403
        )

    def test_login_validation_and_origin(self):
        self.assertEqual(self.client.post("/api/auth/login", json={}).status_code, 400)
        self.assertEqual(
            self.client.post(
                "/api/auth/login", headers={"Origin": "https://other.example"}, json={}
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/auth/login",
                json={"email": "admin@integration.local", "password": "wrong"},
            ).status_code,
            401,
        )
        self.assertEqual(self.client.get("/api/tasks").status_code, 401)

    def test_refresh_and_logout_race(self):
        from concurrent.futures import ThreadPoolExecutor

        h, _ = self.login()
        cookie = self.client.cookies.get("refresh")
        with ThreadPoolExecutor(2) as executor:
            a = executor.submit(
                self.client.post,
                "/api/auth/refresh",
                headers={"Cookie": "refresh=" + cookie},
            )
            b = executor.submit(self.client.post, "/api/auth/logout", headers=h)
            rotated = a.result()
            self.assertIn(rotated.status_code, (200, 401))
            self.assertEqual(b.result().status_code, 200)
        self.assertEqual(self.client.get("/api/auth/me", headers=h).status_code, 401)
        if rotated.status_code == 200:
            self.assertEqual(
                self.client.get(
                    "/api/auth/me",
                    headers={
                        "Authorization": "Bearer " + rotated.json()["accessToken"]
                    },
                ).status_code,
                401,
            )

    def test_task_review_files_alerts_reports_and_worker(self):
        with (
            patch.dict(
                os.environ,
                {"TELEGRAM_BOT_TOKEN": "123:test", "TELEGRAM_CHAT_ID": "123"},
            ),
            patch("src.jobs.maintenance.httpx.post") as deliver,
        ):
            admin, _ = self.login()
            member, user = self.login("employee")
            body = dict(
                title="Weekly inventory",
                assigneeId=user["id"],
                departmentId=str(self.dept),
                dueAt=(now() + timedelta(hours=3)).isoformat() + "Z",
                recurrenceDays=7,
            )
            t = self.client.post("/api/tasks", headers=admin, json=body)
            self.assertEqual(t.status_code, 201, t.text)
            base = "/api/tasks/" + t.json()["id"]
            self.assertEqual(
                self.client.post(
                    base + "/attachments",
                    headers=admin,
                    files={"file": ("x.pdf", b"invalid", "application/pdf")},
                ).status_code,
                400,
            )
            doc = b"%PDF-1.4\n%%EOF"
            r = self.client.post(
                base + "/attachments",
                headers=admin,
                files={"file": ("file.pdf", doc, "application/pdf")},
            )
            self.assertEqual(r.status_code, 201, r.text)
            fid = r.json()["id"]
            with pool().connection() as db:
                key = db.execute(
                    'SELECT path FROM "Attachment" WHERE id=%s', (fid,)
                ).fetchone()["path"]
            self.addCleanup((ROOT / "uploads" / key).unlink, missing_ok=True)
            self.assertEqual(
                self.client.get("/api/attachments/" + fid, headers=member).content, doc
            )
            jobs.maintenance(True)
            jobs.maintenance(True)
            for status in (
                "IN_PROGRESS",
                "IN_REVIEW",
                "REJECTED",
                "IN_PROGRESS",
                "IN_REVIEW",
                "COMPLETED",
            ):
                review = status in ("REJECTED", "COMPLETED")
                r = self.client.patch(
                    base + "/status",
                    headers=admin if review else member,
                    json={"status": status, "comment": "Reviewed"},
                )
                self.assertEqual(r.status_code, 200, r.text)
            jobs.maintenance()
            jobs.maintenance()
            self.assertEqual(
                len(self.client.get(base, headers=admin).json()["approvals"]), 2
            )
            self.assertEqual(
                self.client.get("/api/tasks/board", headers=member).json()["COMPLETED"][
                    "total"
                ],
                1,
            )
            messages = [c.kwargs["json"]["text"] for c in deliver.call_args_list]
            for label in (
                "Logged in",
                "To do",
                "In progress",
                "In review",
                "Changes requested",
                "Completed",
                "Due soon",
            ):
                self.assertTrue(
                    any("Task Status: " + label in m for m in messages), label
                )
            self.assertEqual(sum("Alert: Repeat" in m for m in messages), 1)
            self.assertEqual(sum("Task Status: Due soon" in m for m in messages), 1)
            for source in TITLES:
                r = self.client.get(
                    "/api/reports/preview", params={"module": source}, headers=admin
                )
                self.assertEqual(r.status_code, 200, (source, r.text))
                self.assertIn("headers", r.json())
            for fmt, prefix in (
                ("csv", b"\xef\xbb\xbf"),
                ("xlsx", b"PK"),
                ("pdf", b"%PDF"),
            ):
                r = self.client.get("/api/reports/" + fmt, headers=admin)
                self.assertEqual(r.status_code, 200)
                self.assertTrue(r.content.startswith(prefix))
            self.client.post("/api/auth/logout", headers=admin)
            self.assertIn(
                "Task Status: Logged out", deliver.call_args.kwargs["json"]["text"]
            )
