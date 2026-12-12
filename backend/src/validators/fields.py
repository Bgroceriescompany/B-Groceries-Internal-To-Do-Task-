from uuid import UUID


class ApiError(Exception):
    def __init__(self, status, message, *, clear=False, persist=False):
        self.status, self.message = status, message
        self.clear, self.persist = clear, persist


def require(condition, status=400, message="Invalid request"):
    if not condition:
        raise ApiError(status, message)


def identifier(value):
    try:
        return str(UUID(str(value)))
    except ValueError:
        raise ApiError(400, "Invalid request") from None


def text_field(body, field, minimum, maximum, trim=False):
    value = body.get(field)
    require(isinstance(value, str))
    value = value.strip() if trim else value
    require(minimum <= len(value) <= maximum)
    return value


def integer(value, minimum, maximum):
    try:
        require(not isinstance(value, bool) and str(value).isdigit())
        result = int(value)
    except (TypeError, ValueError):
        raise ApiError(400, "Invalid request") from None
    require(minimum <= result <= maximum)
    return result


def paging(query, default=20):
    page = integer(query.get("page", 1), 1, 2147483647)
    limit = integer(query.get("limit", default), 1, 100)
    return page, limit, (page - 1) * limit
