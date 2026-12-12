import re
import secrets
from collections import defaultdict

from psycopg import sql

from ..modules.tasks import dashboard, grouped, summarize
from ..repositories.database import audit, insert, one, rows, scope
from ..services.security import HASHER, ROLES, revoke_user, role_policy
from ..validators.fields import identifier, paging, require, text_field

USER_FIELDS = 'id,name,email,position,role,active,"departmentId"'


def people(ctx, paginate=True):
    page, limit, offset = paging(ctx.query)
    where, args = scope(ctx.user, "user")
    if ctx.query.get("departmentId"):
        where += ' AND u."departmentId"=%s'
        args.append(identifier(ctx.query["departmentId"]))
    if ctx.query.get("search"):
        where += " AND u.name ILIKE %s"
        args.append("%" + text_field(ctx.query, "search", 0, 200) + "%")
    total = one(ctx.db, 'SELECT count(*) n FROM "User" u WHERE ' + where, args)["n"]
    query = (
        'SELECT u.id,u.name,u.email,u.position,u.role,u.active,u."departmentId",to_json(d) department FROM "User" u LEFT JOIN "Department" d ON d.id=u."departmentId" WHERE '
        + where
        + " ORDER BY u.name,u.id LIMIT %s OFFSET %s"
    )
    return dict(
        items=rows(
            ctx.db,
            query,
            [*args, limit if paginate else 10000, offset if paginate else 0],
        ),
        total=total,
        page=page,
        limit=limit,
    )


def user_write(ctx):
    db, b, u = ctx.db, ctx.body, ctx.user
    reset = ctx.path.endswith("/reset-password")
    create = ctx.method == "POST" and not reset
    password = secrets.token_urlsafe(18) if create or reset else None
    if reset:
        require(
            ctx.id != str(u["id"]),
            400,
            "Use account settings to change your own password",
        )
        result = one(
            db,
            'UPDATE "User" SET "passwordHash"=%s,"credentialVersion"="credentialVersion"+1,"mustChangePassword"=true WHERE id=%s RETURNING email',
            (HASHER.hash(password), ctx.id),
        )
        require(result, 404, "Record not found")
        revoke_user(db, ctx.id)
        ctx.disconnect(ctx.id)
        audit(db, u, "USER_PASSWORD_RESET", ctx.id)
        return dict(result, temporaryPassword=password)
    data = {}
    if create or "name" in b:
        data["name"] = text_field(b, "name", 2, 100, True)
    if create or "email" in b:
        email = text_field(b, "email", 3, 320).lower()
        require(re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email))
        data["email"] = email
    if create or "role" in b:
        require(b.get("role") in ROLES)
        data["role"] = b["role"]
    if create or "departmentId" in b:
        require("departmentId" in b)
        data["departmentId"] = (
            identifier(b["departmentId"]) if b["departmentId"] is not None else None
        )
    if "position" in b:
        data["position"] = (
            None
            if b["position"] is None
            else text_field(b, "position", 0, 100, True) or None
        )
    if create:
        result = insert(
            db,
            "User",
            **data,
            passwordHash=HASHER.hash(password),
            mustChangePassword=True,
        )
        audit(db, u, "USER_CREATED", result["id"])
        ctx.status = 201
        return {
            **{
                k: result[k]
                for k in ("id", "name", "email", "position", "role", "departmentId")
            },
            "temporaryPassword": password,
        }
    if "active" in b:
        require(type(b["active"]) is bool)
        data["active"] = b["active"]
    require(data)
    require(
        ctx.id != str(u["id"]) or set(data) == {"position"},
        400,
        "Use another administrator to change your own access",
    )
    if u["role"] != "ADMIN":
        require(
            set(b) == {"position"}, 403, "Only administrators may change account access"
        )
        require(
            u["role"] != "EMPLOYEE" or ctx.id == str(u["id"]), 403, "Permission denied"
        )
    changed = bool(set(data) & {"active", "email", "role", "departmentId"})
    setters = [sql.SQL("{}=%s").format(sql.Identifier(k)) for k in data]
    if changed:
        setters.append(sql.SQL('"credentialVersion"="credentialVersion"+1'))
    where, args = "id=%s", [ctx.id]
    if u["role"] == "MANAGER":
        where += ' AND "departmentId"=%s'
        args.append(u["departmentId"])
    result = one(
        db,
        sql.SQL(
            'UPDATE "User" SET {} WHERE ' + where + " RETURNING " + USER_FIELDS
        ).format(sql.SQL(",").join(setters)),
        [*data.values(), *args],
    )
    require(result, 404, "Record not found")
    if changed:
        revoke_user(db, ctx.id)
        ctx.disconnect(ctx.id)
    audit(
        db,
        u,
        "USER_ACCESS_UPDATED"
        if changed
        else "USER_PROFILE_UPDATED"
        if "name" in data
        else "POSITION_UPDATED",
        ctx.id,
    )
    return result


def departments(ctx):
    scoped = ctx.user["role"] in ("MANAGER", "EMPLOYEE")
    deps = rows(
        ctx.db,
        """SELECT d.*,count(u.id) AS members,count(u.id) FILTER(WHERE u.active) AS "activeMembers"
        FROM "Department" d LEFT JOIN "User" u ON u."departmentId"=d.id """
        + ("WHERE d.id=%s " if scoped else "")
        + "GROUP BY d.id ORDER BY d.name",
        [ctx.user["departmentId"]] if scoped else [],
    )
    by_department = defaultdict(list)
    for t in grouped(ctx):
        by_department[t["departmentId"]].append(t)
    for d in deps:
        d["performance"] = summarize(by_department[d["id"]])
        d["_count"] = dict(users=d.pop("members"), tasks=d["performance"]["total"])
    return deps


def directory_route(ctx):
    db, u, p = ctx.db, ctx.user, ctx.path
    if p in ("/kpis", "/dashboards"):
        return dashboard(ctx)
    if p.startswith("/users") or p == "/employees":
        return people(ctx) if ctx.method == "GET" else user_write(ctx)
    if p.startswith("/departments"):
        if ctx.method == "GET":
            return departments(ctx)
        name = text_field(ctx.body, "name", 2, 100, True)
        if ctx.method == "POST":
            result = insert(db, "Department", name=name)
            ctx.status = 201
            audit(db, u, "DEPARTMENT_CREATED", result["id"])
        else:
            require(
                u["role"] in ROLES[:2] or str(u["departmentId"]) == ctx.id,
                403,
                "Department access denied",
            )
            result = one(
                db,
                'UPDATE "Department" SET name=%s WHERE id=%s RETURNING *',
                (name, ctx.id),
            )
            require(result, 404, "Record not found")
            audit(db, u, "DEPARTMENT_RENAMED", ctx.id)
        return result
    if p == "/assignment":
        scoped = u["role"] == "MANAGER"
        return rows(
            db,
            """SELECT d.id,d.name,coalesce(json_agg(json_build_object('id',u.id,'name',u.name)) FILTER(WHERE u.id IS NOT NULL),'[]') users
            FROM "Department" d LEFT JOIN "User" u ON u."departmentId"=d.id AND u.active """
            + ("WHERE d.id=%s " if scoped else "")
            + "GROUP BY d.id ORDER BY d.name",
            [u["departmentId"]] if scoped else [],
        )
    if p.startswith("/roles"):
        if ctx.method == "GET":
            return [role_policy(db, r) for r in ROLES]
        role = ctx.params["role"]
        require(role in ROLES[1:])
        policy = role_policy(db, role)
        selected = ctx.body.get("modules")

        def valid(seq, allowed):
            return (
                isinstance(seq, list)
                and all(isinstance(v, str) and v in allowed for v in seq)
                and len(set(seq)) == len(seq)
            )

        require(valid(selected, policy["available"]))
        edits = ctx.body.get(
            "modifyModules", [k for k in policy["modifyModules"] if k in selected]
        )
        require(valid(edits, set(selected) & set(policy["editable"])))
        db.execute(
            'INSERT INTO "RolePolicy"(role,modules,"modifyModules") VALUES (%s,%s,%s) ON CONFLICT(role) DO UPDATE SET modules=excluded.modules,"modifyModules"=excluded."modifyModules"',
            (role, selected, edits),
        )
        audit(db, u, "ROLE_MODULES_UPDATED", role)
        for person in rows(db, 'SELECT id FROM "User" WHERE role=%s', (role,)):
            ctx.disconnect(str(person["id"]))
        return dict(role=role, modules=selected, modifyModules=edits)
    if p == "/audit":
        page, limit, offset = paging(ctx.query)
        items = rows(
            db,
            """SELECT a.*,json_build_object('name',u.name) actor FROM "Audit" a JOIN "User" u ON u.id=a."actorId" ORDER BY a."createdAt" DESC,a.id DESC LIMIT %s OFFSET %s""",
            (limit, offset),
        )
        return dict(
            items=items,
            total=one(db, 'SELECT count(*) n FROM "Audit"')["n"],
            page=page,
            limit=limit,
        )
    if ctx.method == "PATCH":
        if p.endswith("read-all"):
            return {
                "count": db.execute(
                    'UPDATE "Notification" SET read=true WHERE NOT read AND "userId"=%s',
                    (u["id"],),
                ).rowcount
            }
        db.execute(
            'UPDATE "Notification" SET read=true WHERE "userId"=%s AND id=%s',
            (u["id"], ctx.id),
        )
        return {"ok": True}
    counts = one(
        db,
        'SELECT count(*) total,count(*) FILTER(WHERE NOT read) unread FROM "Notification" WHERE "userId"=%s',
        (u["id"],),
    )
    if p.endswith("/unread"):
        return {"unread": counts["unread"]}
    _, limit, offset = paging(ctx.query)
    where, args = scope(u)
    items = rows(
        db,
        'SELECT n.id,n."userId",n.message,n.read,n."emailedAt",n."createdAt",t.id AS "taskId" FROM "Notification" n LEFT JOIN "Task" t ON t.id=n."taskId" AND '
        + where
        + ' AND %s WHERE n."userId"=%s ORDER BY n."createdAt" DESC,n.id DESC LIMIT %s OFFSET %s',
        [
            *args,
            bool(set(ctx.policy["modules"]) & {"tasks", "approvals"}),
            u["id"],
            limit,
            offset,
        ],
    )
    return (
        dict(items=items, **counts) if ctx.query.get("includeCounts") == "1" else items
    )
