"""Database administration and local test entry points for the KPI service."""

import argparse
import hashlib
import os
import re
import sys
from urllib.parse import parse_qs, urlsplit, urlunsplit
from uuid import uuid4

import psycopg
from psycopg import sql

from src.config.settings import ROOT, connection_settings
from src.repositories.database import pool
from src.services.security import HASHER


def migrate():
    # Retain Prisma's migration ledger so existing databases resume at the
    # correct migration and a failed SQL file is rolled back atomically.
    url, schema = connection_settings(os.environ["DATABASE_URL"])
    with psycopg.connect(url) as db:
        db.execute("SELECT pg_advisory_xact_lock(72707369)")
        if not db.execute(
            "SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=%s)", (schema,)
        ).fetchone()[0]:
            db.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        db.execute(
            sql.SQL("SET LOCAL search_path TO {}").format(sql.Identifier(schema))
        )
        db.execute("""CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
            id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz,
            migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
            started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)""")
        applied = {}
        for name, checksum, finished in db.execute(
            'SELECT migration_name,checksum,finished_at FROM "_prisma_migrations" WHERE rolled_back_at IS NULL'
        ):
            if finished is None:
                raise RuntimeError(
                    "Resolve the previous unfinished migration before continuing: "
                    + name
                )
            applied[name] = checksum
        for path in sorted((ROOT / "prisma" / "migrations").glob("*/migration.sql")):
            name = path.parent.name
            script = path.read_text(encoding="utf-8")
            digest = lambda s: hashlib.sha256(s.encode()).hexdigest()
            if name in applied:
                if applied[name] not in (
                    digest(script),
                    digest(script.replace("\n", "\r\n")),
                ):
                    raise RuntimeError("An applied migration has changed: " + name)
                continue
            # Some checked-in SQL files supply their own transaction. The
            # runner already owns the transaction, schema and advisory lock.
            wrapper = re.fullmatch(
                r"\s*BEGIN;\s*(.*?)\s*COMMIT;\s*", script, re.S | re.I
            )
            db.execute(wrapper.group(1) if wrapper else script, prepare=False)
            db.execute(
                'INSERT INTO "_prisma_migrations"(id,checksum,migration_name,finished_at,applied_steps_count) VALUES (%s,%s,%s,now(),1)',
                (str(uuid4()), digest(script), name),
            )
            print("Applied", name)


def seed():
    password = os.getenv("SEED_PASSWORD", "")
    if len(password) < 12:
        raise ValueError("Set SEED_PASSWORD with at least 12 characters")
    with pool().connection() as db:
        dept = db.execute(
            'INSERT INTO "Department"(id,name) VALUES (%s,%s) ON CONFLICT(name) DO UPDATE SET name=excluded.name RETURNING id',
            (uuid4(), "Operations"),
        ).fetchone()
        db.execute(
            'INSERT INTO "User"(id,name,email,role,"departmentId","passwordHash") VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT(email) DO NOTHING',
            (
                uuid4(),
                "System Administrator",
                os.getenv("SEED_EMAIL", "admin@bgroceries.local").lower(),
                "ADMIN",
                dept["id"],
                HASHER.hash(password),
            ),
        )


def provider(name):
    u = urlsplit(os.environ["DATABASE_URL"])
    q = parse_qs(u.query)
    host = u.hostname or ""
    domain = (
        (
            re.fullmatch(r"ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech", host)
            and not host.split(".")[0].endswith("-pooler")
        )
        if name == "neon"
        else re.fullmatch(
            r"(?:db\.[a-z0-9]+\.supabase\.co|[a-z0-9-]+\.pooler\.supabase\.com)", host
        )
    )
    if not (
        domain
        and u.scheme in ("postgres", "postgresql")
        and u.username
        and u.password
        and (u.port or 5432) == 5432
        and q.get("sslmode") == ["verify-full"]
        and q.get("schema") == ["bgroceries"]
        and (len(u.path) > 1 if name == "neon" else u.path == "/postgres")
    ):
        raise ValueError(
            f"Configure a {name} PostgreSQL URL with sslmode=verify-full and schema=bgroceries"
        )
    with pool().connection() as db:
        db.execute("SELECT 1")


def test(integration, create=False):
    import unittest

    if integration:
        u = urlsplit(os.getenv("TEST_DATABASE_URL") or os.environ["DATABASE_URL"])
        if not os.getenv("TEST_DATABASE_URL"):
            if u.hostname not in ("localhost", "127.0.0.1", "::1", "postgres"):
                raise ValueError("Set TEST_DATABASE_URL to an isolated test database")
            u = u._replace(path="/bgroceries_test")
        if not u.path.endswith("_test"):
            raise ValueError("Integration tests require a database ending in _test")
        if create:
            if u.hostname != "postgres" or u.path != "/bgroceries_test":
                raise ValueError(
                    "Automatic test database creation requires the local Docker stack"
                )
            admin = urlunsplit(u._replace(path="/postgres"))
            with psycopg.connect(connection_settings(admin)[0], autocommit=True) as db:
                if not db.execute(
                    "SELECT 1 FROM pg_database WHERE datname='bgroceries_test'"
                ).fetchone():
                    db.execute("CREATE DATABASE bgroceries_test")
        os.environ["DATABASE_URL"] = urlunsplit(u)
        os.environ["INTEGRATION_TEST"] = "1"
    suite = unittest.defaultTestLoader.discover(
        str(ROOT / "tests"), pattern="test_*.py"
    )
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "command", choices=["setup", "migrate", "seed", "test", "integration", "worker"]
    )
    parser.add_argument("--provider", choices=["neon", "supabase"])
    parser.add_argument("--create-test-db", action="store_true")
    args = parser.parse_args()
    if args.provider:
        provider(args.provider)
    if args.command in ("setup", "migrate"):
        migrate()
    if args.command in ("setup", "seed"):
        seed()
    if args.command in ("test", "integration"):
        sys.exit(test(args.command == "integration", args.create_test_db))
    if args.command == "worker":
        from src.jobs.maintenance import run

        run()
