from datetime import datetime
from uuid import UUID

from .dates import iso


def encode(value):
    if isinstance(value, datetime):
        return iso(value)
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, dict):
        return {
            k: (
                iso(datetime.fromisoformat(v))
                if k == "createdAt" and isinstance(v, str) and not v.endswith("Z")
                else encode(v)
            )
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [encode(v) for v in value]
    return value
