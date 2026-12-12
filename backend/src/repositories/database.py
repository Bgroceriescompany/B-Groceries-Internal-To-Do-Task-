import os
from functools import lru_cache
from urllib.parse import parse_qsl, urlsplit
from uuid import uuid4

from psycopg import sql
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from ..config.settings import connection_settings


@lru_cache
def pool(replica=False):
    source = os.environ["DATABASE_READ_URL" if replica else "DATABASE_URL"]
    url, schema = connection_settings(source)
    if replica and "schema" not in dict(parse_qsl(urlsplit(source).query)):
        _, schema = connection_settings(os.environ["DATABASE_URL"])

    def configure(conn):
        conn.execute(sql.SQL("SET search_path TO {}").format(sql.Identifier(schema)))
        conn.execute("SET TIME ZONE 'UTC'")
        conn.commit()

    return ConnectionPool(
        url,
        min_size=0,
        max_size=int(
            os.getenv(
                "DB_REPLICA_POOL_MAX" if replica else "DB_POOL_MAX",
                "4" if os.getenv("VERCEL") else "10",
            )
        ),
        timeout=1.2 if replica else 5,
        kwargs={
            "row_factory": dict_row,
            "prepare_threshold": None,
            "connect_timeout": 5,
        },
        configure=configure,
    )


def rows(db, query, params=()):
    return db.execute(query, params).fetchall()


def one(db, query, params=()):
    return db.execute(query, params).fetchone()


def insert(db, table, **data):
    data.setdefault("id", uuid4())
    query = sql.SQL("INSERT INTO {} ({}) VALUES ({}) RETURNING *").format(
        sql.Identifier(table),
        sql.SQL(",").join(map(sql.Identifier, data)),
        sql.SQL(",").join(sql.Placeholder() for _ in data),
    )
    return one(db, query, tuple(data.values()))


def audit(db, user, action, entity):
    insert(db, "Audit", actorId=user["id"], action=action, entityId=str(entity))


def scope(user, entity="task"):
    if user["role"] == "EMPLOYEE":
        return ('t."assigneeId"=%s' if entity == "task" else "u.id=%s"), [user["id"]]
    if user["role"] == "MANAGER":
        return ('t."departmentId"=%s' if entity == "task" else 'u."departmentId"=%s'), [
            user["departmentId"]
        ]
    return "TRUE", []
