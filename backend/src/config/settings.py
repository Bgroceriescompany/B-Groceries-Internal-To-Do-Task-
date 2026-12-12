from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

import certifi
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")


def connection_settings(url):
    parts = urlsplit(url)
    params = dict(parse_qsl(parts.query))
    schema = params.pop("schema", "public")
    for key in (
        "pgbouncer",
        "connection_limit",
        "pool_timeout",
        "statement_cache_size",
    ):
        params.pop(key, None)
    if params.get("sslmode") == "verify-full" and "sslrootcert" not in params:
        params["sslrootcert"] = (
            certifi.where() if (parts.hostname or "").endswith(".neon.tech") else "system"
        )
    # libpq decodes percent escapes, but treats '+' as a literal plus.
    return urlunsplit(parts._replace(query=urlencode(params, quote_via=quote))), schema
