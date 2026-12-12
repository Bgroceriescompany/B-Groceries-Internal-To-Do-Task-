import os
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from psycopg import OperationalError
from psycopg_pool import PoolTimeout

from ..repositories.database import one, pool
from ..validators.fields import ApiError

_guard = Lock()
_blocked = 0
_fallback_times = []
_fallback_lock = Lock()


def enabled():
    return os.getenv(
        "READ_REPLICA_ENABLED", "true" if os.getenv("DATABASE_READ_URL") else "false"
    ).lower() in ("true", "1")


def validate():
    if enabled():
        w, r = map(
            urlsplit, [os.environ["DATABASE_URL"], os.environ["DATABASE_READ_URL"]]
        )
        schema = parse_qs(w.query).get("schema", ["public"])
        if (
            not r.hostname
            or r.path != w.path
            or parse_qs(r.query).get("schema", schema) != schema
            or (w.hostname.replace("-pooler.", "."), w.port or 5432)
            == (r.hostname.replace("-pooler.", "."), r.port or 5432)
        ):
            raise ValueError(
                "Configure a separate read replica for the same database and schema"
            )


def fence(db):
    return one(
        db,
        "SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off' AS writable, pg_current_wal_insert_lsn()::text lsn,current_setting('neon.timeline_id',true) branch",
    )


def probe(db, primary):
    state = one(
        db,
        "SELECT pg_is_in_recovery() recovery,current_setting('neon.timeline_id',true) branch, greatest(0,pg_wal_lsn_diff(%s,pg_last_wal_replay_lsn()))::float8 lag,pg_last_wal_replay_lsn() IS NOT NULL replay",
        (primary["lsn"],),
    )
    valid = (
        state["recovery"]
        and state["replay"]
        and primary["branch"] == state["branch"]
        and (
            not urlsplit(os.environ["DATABASE_URL"]).hostname.endswith(".neon.tech")
            or bool(primary["branch"])
        )
    )
    return ("ready" if state["lag"] == 0 else "lagging") if valid else "invalid", state[
        "lag"
    ]


def health(db):
    primary = fence(db)
    result = dict(primary=primary["writable"], replica="disabled")
    if enabled():
        try:
            with pool(True).connection() as r:
                result["replica"], result["lagBytes"] = probe(r, primary)
        except (OperationalError, PoolTimeout):
            result["replica"] = "unavailable"
    return result


def read(ctx, handler):
    global _blocked
    if not enabled() or ctx.primary_only:
        return handler(ctx)
    primary = ctx.db
    stamp = fence(primary)
    if monotonic() >= _blocked:
        try:
            with pool(True).connection() as replica:
                replica.execute("SET TRANSACTION READ ONLY")
                replica.execute("SET LOCAL statement_timeout='2500ms'")
                state, _ = probe(replica, stamp)
                if state == "ready":
                    ctx.db = replica
                    return handler(ctx)
                if state == "invalid":
                    _blocked = monotonic() + 15
        except (OperationalError, PoolTimeout):
            _blocked = monotonic() + 15
        finally:
            ctx.db = primary
    with _guard:
        clock = monotonic()
        _fallback_times[:] = [s for s in _fallback_times if clock - s < 10]
        if len(_fallback_times) >= 20 or not _fallback_lock.acquire(blocking=False):
            raise ApiError(503, "Read service temporarily busy")
        _fallback_times.append(clock)
    try:
        primary.commit()  # Authentication on the writer completed before this read.
        primary.execute("SET TRANSACTION READ ONLY")
        primary.execute("SET LOCAL statement_timeout='2500ms'")
        if not one(
            primary,
            "SELECT pg_try_advisory_xact_lock(1695233701,1) OR pg_try_advisory_xact_lock(1695233701,2) admitted",
        )["admitted"]:
            raise ApiError(503, "Read service temporarily busy")
        return handler(ctx)
    finally:
        _fallback_lock.release()
