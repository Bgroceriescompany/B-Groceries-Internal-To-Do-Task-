import math
import os
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from fastapi.responses import Response

from ..config.settings import ROOT
from ..repositories.database import audit, insert, one, rows, scope
from ..utils.dates import now
from ..validators.fields import identifier, integer, paging, require, text_field

STATUSES = ["TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"]
TASK_FROM = """ FROM "Task" t JOIN "User" a ON a.id=t."assigneeId"
 JOIN "User" c ON c.id=t."creatorId" JOIN "Department" d ON d.id=t."departmentId" """
FIELDS = """t.*,json_build_object('id',a.id,'name',a.name,'email',a.email) AS assignee,
 json_build_object('id',c.id,'name',c.name) AS creator,to_json(d) AS department"""
META = "id,name,mime,size"


def date_value(value):
    require(isinstance(value, str))
    try:
        dt = datetime.fromisoformat(value)
        require(dt.tzinfo is not None)
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    except ValueError:
        require(False)


def attachment(ctx, task_id):
    require(ctx.file, 400, "Upload a PDF, PNG, or JPEG")
    name, mime, data = ctx.file
    signatures = {
        "application/pdf": b"%PDF-",
        "image/png": bytes.fromhex("89504E470D0A1A0A"),
        "image/jpeg": bytes.fromhex("FFD8FF"),
    }
    require(
        mime in signatures and data.startswith(signatures[mime]),
        400,
        "File contents do not match its type",
    )
    storage_key = str(uuid4())
    contents = data
    if ctx.path.endswith("/attachments") and os.getenv("VERCEL") != "1":
        target = ROOT / "uploads" / storage_key
        target.parent.mkdir(exist_ok=True)
        with target.open("xb") as stream:
            ctx.created_files.append(target)
            stream.write(data)
        contents = None
    result = insert(
        ctx.db,
        "Attachment",
        taskId=task_id,
        name=Path(name.replace("\\", "/")).name[:200],
        mime=mime,
        size=len(data),
        path=storage_key,
        contents=contents,
    )
    audit(ctx.db, ctx.user, "ATTACHMENT_CREATED", result["id"])
    return {k: result[k] for k in META.split(",")}


def list_tasks(ctx, board=False):
    q = ctx.query
    page, limit, offset = paging(q, 10 if board else 20)
    restriction, params = scope(ctx.user)
    parts = [restriction]
    period = q.get("period", "all")
    require(period in ("week", "all"))
    if period == "week":
        parts.append(
            """(t.status <> 'COMPLETED' OR coalesce(t."completedAt",t."updatedAt")>current_timestamp-interval '7 days')"""
        )
    if q.get("overdue") == "1":
        parts.append("""t.status <> 'COMPLETED' AND t."dueAt"<current_timestamp""")
    if q.get("departmentId"):
        parts.append('t."departmentId"=%s')
        params.append(identifier(q["departmentId"]))
    if q.get("search"):
        parts.append("t.title ILIKE %s")
        params.append("%" + text_field(q, "search", 0, 200) + "%")
    status = q.get("status")
    if ctx.path == "/approvals" and status not in (
        "IN_REVIEW",
        "COMPLETED",
        "REJECTED",
    ):
        status = "IN_REVIEW"
    if status:
        require(status in STATUSES)
        parts.append("t.status=%s")
        params.append(status)
    sort, direction = q.get("sort", "dueAt"), q.get("order", "asc")
    require(sort in ("dueAt", "createdAt", "title") and direction in ("asc", "desc"))
    order = f' ORDER BY t."{sort}" {direction},t.id'

    def page_for(stage, page):
        condition = " AND ".join(parts) + (" AND t.status=%s" if stage else "")
        values = params + ([stage] if stage else [])
        total = one(
            ctx.db, 'SELECT count(*) AS n FROM "Task" t WHERE ' + condition, values
        )["n"]
        data = rows(
            ctx.db,
            "SELECT "
            + FIELDS
            + TASK_FROM
            + " WHERE "
            + condition
            + order
            + " LIMIT %s OFFSET %s",
            [*values, limit, (page - 1) * limit],
        )
        return dict(items=data, total=total, page=page, limit=limit)

    if not board:
        return page_for(None, page)
    stages = [
        s
        for s in STATUSES
        if (not status or status == s) and (q.get("overdue") != "1" or s != "COMPLETED")
    ]
    columns = {}
    offsets = []
    for stage in stages:
        pg = integer(q.get("page_" + stage, page), 1, 2147483647)
        columns[stage] = dict(items=[], page=pg, limit=limit, total=0)
        offsets.append((pg - 1) * limit)
    if stages:
        query = (
            """WITH requested AS (SELECT * FROM unnest(%s::text[],%s::bigint[]) AS r(stage,skip)),
         ranked AS (SELECT t.id,t.status,r.skip,row_number() OVER(PARTITION BY t.status"""
            + order
            + """) rn,
         count(*) OVER(PARTITION BY t.status) total FROM "Task" t JOIN requested r ON r.stage=t.status::text WHERE """
            + " AND ".join(parts)
            + """)
         SELECT t.id,t.title,t."dueAt",t.priority,t.status,ranked.rn,ranked.skip,ranked.total,
         json_build_object('name',a.name) assignee,json_build_object('name',c.name) creator,
         json_build_object('name',d.name) department """
            + TASK_FROM
            + """ JOIN ranked ON ranked.id=t.id
         WHERE rn=1 OR rn BETWEEN skip+1 AND skip+%s ORDER BY t.status,rn"""
        )
        for row in rows(ctx.db, query, [stages, offsets, *params, limit]):
            col = columns[row.pop("status")]
            col["total"] = row.pop("total")
            if row.pop("rn") > row.pop("skip"):
                col["items"].append(row)
    return columns


def task_route(ctx):
    db, u, path, b = ctx.db, ctx.user, ctx.path, ctx.body
    if path in ("/tasks", "/approvals", "/tasks/board") and ctx.method == "GET":
        return list_tasks(ctx, path.endswith("/board"))
    where, params = scope(u)
    if path == "/attachments/{id}":
        file = one(
            db,
            'SELECT f.* FROM "Attachment" f JOIN "Task" t ON f."taskId"=t.id WHERE f.id=%s AND '
            + where,
            [ctx.id, *params],
        )
        require(file, 404, "File not found")
        data = file["contents"]
        if data is None:
            require(
                os.getenv("VERCEL") != "1", 404, "File is stored on the original host"
            )
            data = (ROOT / "uploads" / Path(file["path"]).name).read_bytes()
        return Response(
            bytes(data),
            media_type=file["mime"],
            headers={
                "Content-Disposition": "attachment; filename*=UTF-8''"
                + quote(file["name"], safe="")
            },
        )
    if path == "/tasks":
        title = text_field(b, "title", 3, 200, True)
        desc = text_field(
            {"description": b.get("description", "")}, "description", 0, 10000
        )
        dept, uid = identifier(b.get("departmentId")), identifier(b.get("assigneeId"))
        require(
            u["role"] != "MANAGER" or str(u["departmentId"]) == dept,
            403,
            "Department access denied",
        )
        person = one(
            db,
            'SELECT name FROM "User" WHERE id=%s AND active AND "departmentId"=%s',
            (uid, dept),
        )
        require(person, 400, "Assignee must belong to the task department")
        due = date_value(b.get("dueAt"))
        start = date_value(b["startAt"]) if b.get("startAt") is not None else None
        weight, priority, repeat = (
            b.get("weight", 1),
            b.get("priority", "MEDIUM"),
            b.get("recurrenceDays"),
        )
        require(
            (start is None or start <= due)
            and priority in ("LOW", "MEDIUM", "HIGH", "URGENT")
            and type(weight) in (int, float)
            and 0 < weight <= 100
        )
        require(repeat is None or type(repeat) is int and 1 <= repeat <= 365)
        task = insert(
            db,
            "Task",
            title=title,
            description=desc,
            departmentId=dept,
            assigneeId=uid,
            creatorId=u["id"],
            dueAt=due,
            startAt=start,
            weight=weight,
            priority=priority,
            recurrenceDays=repeat,
            updatedAt=now(),
        )
        tid = task["id"]
        if ctx.file:
            attachment(ctx, tid)
        insert(db, "TaskHistory", taskId=tid, actorId=u["id"], action="CREATED")
        audit(db, u, "TASK_CREATED", tid)
        ctx.notify(uid, tid, f"New task: {title} (assigned by {u['name']})")
        ctx.alert(person["name"], "To do", title, u["name"])
        ctx.status = 201
        return dict(task, creator=dict(id=u["id"], name=u["name"]))
    task = one(
        db,
        "SELECT "
        + FIELDS
        + TASK_FROM
        + " WHERE t.id=%s AND "
        + where
        + (" FOR UPDATE OF t" if ctx.method != "GET" else ""),
        [ctx.id, *params],
    )
    require(task, 404, "Task not found")
    tid = task["id"]
    if ctx.method == "GET":
        return dict(
            task,
            history=rows(
                db,
                'SELECT * FROM "TaskHistory" WHERE "taskId"=%s ORDER BY "createdAt" DESC',
                (tid,),
            ),
            approvals=rows(
                db,
                """SELECT a.*,json_build_object('name',u.name) reviewer FROM "Approval" a JOIN "User" u ON u.id=a."reviewerId" WHERE a."taskId"=%s ORDER BY a."createdAt" DESC""",
                (tid,),
            ),
            attachments=rows(
                db, f'SELECT {META} FROM "Attachment" WHERE "taskId"=%s', (tid,)
            ),
        )
    if path.endswith("/attachments"):
        ctx.status = 201
        return attachment(ctx, tid)
    status = b.get("status")
    require(status in STATUSES[1:])
    comment = text_field({"comment": b.get("comment", "")}, "comment", 0, 2000)
    review = status in ("COMPLETED", "REJECTED")
    if review:
        require(
            u["role"] != "EMPLOYEE" and u["id"] != task["assigneeId"],
            403,
            "An independent manager must review this task",
        )
        require(task["status"] == "IN_REVIEW", 409, "Task must be submitted for review")
        insert(
            db,
            "Approval",
            taskId=tid,
            reviewerId=u["id"],
            decision=status,
            comment=comment,
        )
        recipients = [task["assigneeId"]]
    else:
        require(
            u["id"] == task["assigneeId"] or u["role"] == "ADMIN",
            403,
            "Only the assignee may submit work",
        )
        require(
            (status == "IN_PROGRESS" and task["status"] in ("TODO", "REJECTED"))
            or (status == "IN_REVIEW" and task["status"] == "IN_PROGRESS"),
            409,
            "Invalid task transition",
        )
        recipients = [
            r["id"]
            for r in rows(
                db,
                """SELECT id FROM "User" WHERE active AND id<>%s AND (role IN ('ADMIN','DIRECTOR') OR (role='MANAGER' AND "departmentId"=%s))""",
                (u["id"], task["departmentId"]),
            )
        ]
    result = one(
        db,
        'UPDATE "Task" SET status=%s,"updatedAt"=%s,"completedAt"=%s WHERE id=%s RETURNING *',
        (status, now(), now() if status == "COMPLETED" else None, tid),
    )
    insert(
        db,
        "TaskHistory",
        taskId=tid,
        actorId=u["id"],
        action=status + (": " + comment if comment else ""),
    )
    audit(db, u, "TASK_" + status, tid)
    for person in recipients:
        ctx.notify(person, tid, task["title"] + ": " + status)
    ctx.alert(
        task["assignee"]["name"],
        {
            "IN_PROGRESS": "In progress",
            "IN_REVIEW": "In review",
            "COMPLETED": "Completed",
            "REJECTED": "Changes requested",
        }[status],
        task["title"],
        task["creator"]["name"],
        comment=comment if status == "REJECTED" else "",
    )
    return result


COUNTS = """count(*) count,sum(t.weight) weight,
    count(*) FILTER(WHERE t.status='COMPLETED' AND t."completedAt"<=t."dueAt") ontime,
    count(*) FILTER(WHERE t.status<>'COMPLETED' AND t."dueAt"<current_timestamp) overdue"""


def summarize(groups):
    total = sum(r["count"] for r in groups)
    completed = sum(r["count"] for r in groups if r["status"] == "COMPLETED")
    weight = sum(r["weight"] for r in groups)

    def rate(n, d):
        return math.floor(100 * n / d + 0.5) if d else 0

    return dict(
        total=total,
        completed=completed,
        inReview=sum(r["count"] for r in groups if r["status"] == "IN_REVIEW"),
        overdue=sum(r["overdue"] for r in groups),
        completionRate=rate(completed, total),
        onTimeRate=rate(sum(r["ontime"] for r in groups), completed),
        weightedScore=rate(
            sum(r["weight"] for r in groups if r["status"] == "COMPLETED"), weight
        ),
    )


def metrics(tasks):
    clock = now()
    return summarize(
        [
            dict(
                status=t["status"],
                count=1,
                weight=t["weight"],
                ontime=int(
                    bool(
                        t["status"] == "COMPLETED"
                        and t["completedAt"]
                        and t["completedAt"] <= t["dueAt"]
                    )
                ),
                overdue=int(t["status"] != "COMPLETED" and t["dueAt"] < clock),
            )
            for t in tasks
        ]
    )


def grouped(ctx):
    where, args = scope(ctx.user)
    return rows(
        ctx.db,
        """SELECT t.status,t."departmentId",t."assigneeId",a.position,a.name assignee,d.name department,"""
        + COUNTS
        + """ FROM "Task" t JOIN "User" a ON a.id=t."assigneeId" JOIN "Department" d ON d.id=t."departmentId" WHERE """
        + where
        + ' GROUP BY t.status,t."departmentId",t."assigneeId",a.id,d.id ORDER BY min(t."dueAt"),min(t.id::text)',
        args,
    )


def task_records(ctx, extra="", params=(), limit=""):
    where, values = scope(ctx.user)
    return rows(
        ctx.db,
        "SELECT "
        + FIELDS
        + ",a.position"
        + TASK_FROM
        + " WHERE "
        + where
        + extra
        + ' ORDER BY t."dueAt",t.id '
        + limit,
        [*values, *params],
    )


def dashboard(ctx):
    tasks = grouped(ctx)
    groups, members, positions = defaultdict(list), defaultdict(list), defaultdict(list)
    heads, names = defaultdict(set), {}
    where, args = scope(ctx.user, "user")
    for person in rows(
        ctx.db, 'SELECT u.id,u.position FROM "User" u WHERE active AND ' + where, args
    ):
        position = person["position"]
        key = (position or "").strip().lower()
        heads[key].add(person["id"])
        names.setdefault(key, position)
    for t in tasks:
        groups[t["department"]].append(t)
        members[t["assigneeId"]].append(t)
        key = (t["position"] or "").strip().lower()
        positions[key].append(t)
        heads[key].add(t["assigneeId"])
        names.setdefault(key, t["position"])
    return dict(
        **summarize(tasks),
        personal=dict(
            position=ctx.user["position"], **summarize(members.get(ctx.user["id"], []))
        ),
        positions=[
            dict(position=names[k], headcount=len(heads[k]), **summarize(positions[k]))
            for k in sorted(heads, key=lambda s: s or "\uffff")
        ],
        departments=[dict(name=k, **summarize(v)) for k, v in groups.items()],
        members=[
            dict(
                id=k,
                name=v[0]["assignee"],
                position=v[0]["position"],
                **summarize(v),
            )
            for k, v in members.items()
        ],
        statuses=[
            dict(name=s, value=sum(t["count"] for t in tasks if t["status"] == s))
            for s in STATUSES
        ],
    )
