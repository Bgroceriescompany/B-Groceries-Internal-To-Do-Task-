import hmac
import os

from fastapi.responses import Response

from ..jobs.maintenance import maintenance
from ..modules.reports import report_route
from ..modules.tasks import task_route
from ..modules.workspace import directory_route
from ..repositories import replica
from ..repositories.database import one, pool
from ..services.security import auth_route, authorize
from ..validators.fields import ApiError, require


def process(ctx):
    p = ctx.path
    if p == "/maintenance":
        require(
            os.getenv("VERCEL") == "1" and os.getenv("CRON_SECRET"), 404, "Not found"
        )
        require(
            hmac.compare_digest(
                (ctx.authorization or "").encode(),
                ("Bearer " + os.environ["CRON_SECRET"]).encode(),
            ),
            401,
            "Unauthorized",
        )
        maintenance()
        return Response(status_code=204)
    with pool().connection() as db:
        ctx.db = db
        try:
            if p == "/health":
                one(db, "SELECT 1")
                return {"status": "ok"}
            authorize(ctx)
            if p.startswith("/auth/"):
                return auth_route(ctx)
            if p == "/health/database":
                result = replica.health(db)
                ctx.status = (
                    200
                    if result["primary"] and result["replica"] in ("ready", "disabled")
                    else 503
                )
                return result
            if p.startswith("/reports/"):
                if ctx.params.get("format"):
                    require(ctx.params["format"] in ("csv", "pdf", "xlsx"))
                if p.endswith("/assignees") or ctx.query.get("module") in (
                    "employees",
                    "notifications",
                    "roles",
                    "approvals",
                ):
                    return report_route(ctx)
                return replica.read(ctx, report_route)
            if p.startswith(("/tasks", "/attachments")) or p == "/approvals":
                if ctx.method == "GET" and p in ("/tasks", "/tasks/board"):
                    return replica.read(ctx, task_route)
                return task_route(ctx)
            if ctx.method == "GET" and p in (
                "/dashboards",
                "/kpis",
                "/departments",
                "/audit",
            ):
                return replica.read(ctx, directory_route)
            return directory_route(ctx)
        except ApiError as error:
            if error.persist:
                db.commit()
            raise
