import hashlib
import os
import re
import secrets
import time
from datetime import timedelta
from uuid import UUID, uuid4

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError

from ..repositories.database import audit, insert, one
from ..utils.dates import iso, now
from ..validators.fields import ApiError, require, text_field

HASHER = PasswordHasher()
ROLES = ("ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE")
MODULES = "overview tasks approvals kpis departments employees reports notifications audit about".split()
SIGN_IN = "Please sign in again"


def role_policy(db, role):
    available = [m for m in MODULES if m != "audit" or role in ROLES[:2]]
    editable = [
        m
        for m in MODULES
        if m in ("tasks", "departments", "employees", "notifications")
        or m == "approvals"
        and role != "EMPLOYEE"
    ]
    policy = (
        one(db, 'SELECT * FROM "RolePolicy" WHERE role=%s', (role,))
        if role != "ADMIN"
        else None
    )
    visible = [m for m in available if not policy or m in policy["modules"]]
    default = [
        m
        for m in editable
        if (m != "employees" or role == "ADMIN")
        and (m != "departments" or role in ROLES[:2])
    ]
    modify = [
        m
        for m in editable
        if m in visible and m in (policy["modifyModules"] if policy else default)
    ]
    return dict(
        role=role,
        available=available,
        editable=editable,
        modules=visible,
        modifyModules=modify,
    )


def public(db, user):
    result = {
        k: user[k]
        for k in (
            "id",
            "email",
            "name",
            "role",
            "departmentId",
            "idleTimeoutMinutes",
            "mustChangePassword",
        )
    }
    policy = role_policy(db, user["role"])
    return dict(
        result, modules=policy["modules"], modifyModules=policy["modifyModules"]
    )


def info(session, user):
    return dict(
        id=session["familyId"],
        idleTimeoutMinutes=user["idleTimeoutMinutes"],
        idleExpiresAt=iso(
            session["lastActivityAt"] + timedelta(minutes=user["idleTimeoutMinutes"])
        ),
        absoluteExpiresAt=iso(session["expiresAt"]),
    )


def secret():
    value = os.environ["JWT_SECRET"]
    if len(value) < 32 or value.startswith("replace-with-"):
        raise RuntimeError("Configure JWT_SECRET")
    return value


def claims(header):
    try:
        token = re.fullmatch(r"Bearer (\S+)", header or "").group(1)
        payload = jwt.decode(
            token,
            secret(),
            algorithms=["HS256"],
            issuer="bgroceries",
            audience="bgroceries-web",
            options={
                "require": ["sub", "sid", "jti", "version", "tokenUse", "iat", "exp"]
            },
        )
        for k in ("sub", "sid", "jti"):
            UUID(payload[k])
        if (
            jwt.get_unverified_header(token).get("typ") != "JWT"
            or payload["tokenUse"] != "access"
            or type(payload["version"]) is not int
            or payload["version"] < 0
            or type(payload["iat"]) is not int
            or type(payload["exp"]) is not int
            or not 0 < payload["exp"] - payload["iat"] <= 300
            or payload["iat"] > time.time()
        ):
            raise ValueError()
        return payload
    except (AttributeError, KeyError, TypeError, ValueError, jwt.PyJWTError):
        raise ApiError(401, SIGN_IN) from None


def revoke(db, family):
    for table, key in (("SessionFamily", "id"), ("Session", "familyId")):
        db.execute(
            f'UPDATE "{table}" SET "revokedAt"=%s WHERE "{key}"=%s AND "revokedAt" IS NULL',
            (now(), family),
        )


def revoke_user(db, user_id):
    for table in ("SessionFamily", "Session"):
        db.execute(
            f'UPDATE "{table}" SET "revokedAt"=%s WHERE "userId"=%s AND "revokedAt" IS NULL',
            (now(), user_id),
        )


def live(db, family, uid, version, lock=False):
    family_row = one(
        db,
        'SELECT * FROM "SessionFamily" WHERE id=%s AND "userId"=%s'
        + (" FOR UPDATE" if lock else ""),
        (family, uid),
    )
    require(family_row and not family_row["revokedAt"], 401, SIGN_IN)
    session = one(
        db,
        'SELECT * FROM "Session" WHERE "familyId"=%s AND "userId"=%s AND "revokedAt" IS NULL',
        (family, uid),
    )
    user = one(db, 'SELECT * FROM "User" WHERE id=%s', (uid,))
    require(
        session
        and user
        and user["active"]
        and session["credentialVersion"] == user["credentialVersion"] == version,
        401,
        SIGN_IN,
    )
    if (
        min(
            session["expiresAt"],
            session["lastActivityAt"] + timedelta(minutes=user["idleTimeoutMinutes"]),
        )
        <= now()
    ):
        revoke(db, family)
        raise ApiError(
            401, "Session expired after inactivity. Please sign in again", persist=True
        )
    return user, session


def authenticate(db, header, lock=False):
    c = claims(header)
    return live(db, c["sid"], c["sub"], c["version"], lock)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def signed(ctx, user, session, token):
    issued = int(time.time())
    access = jwt.encode(
        dict(
            sub=str(user["id"]),
            sid=str(session["familyId"]),
            jti=str(uuid4()),
            version=user["credentialVersion"],
            tokenUse="access",
            iat=issued,
            exp=issued + 300,
            iss="bgroceries",
            aud="bgroceries-web",
        ),
        secret(),
        algorithm="HS256",
    )
    ctx.cookie = (token, max(0, int((session["expiresAt"] - now()).total_seconds())))
    return dict(
        user=public(ctx.db, user), session=info(session, user), accessToken=access
    )


def verify_password(stored, provided):
    try:
        return HASHER.verify(stored, provided)
    except VerificationError:
        return False


def auth_route(ctx):
    db, body, path = ctx.db, ctx.body, ctx.path
    token = ctx.refresh if re.fullmatch("[a-f0-9]{96}", ctx.refresh or "") else None
    if path == "/auth/login":
        email = text_field(body, "email", 3, 320)
        require(re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email))
        password = text_field(body, "password", 1, 200)
        user = one(
            db, 'SELECT * FROM "User" WHERE email=%s FOR SHARE', (email.lower(),)
        )
        require(
            user and user["active"] and verify_password(user["passwordHash"], password),
            401,
            "Invalid email or password",
        )
        family = insert(db, "SessionFamily", userId=user["id"])
        token = secrets.token_hex(48)
        session = insert(
            db,
            "Session",
            tokenHash=token_hash(token),
            familyId=family["id"],
            userId=user["id"],
            credentialVersion=user["credentialVersion"],
            expiresAt=now() + timedelta(hours=8),
        )
        ctx.alert(user["name"], "Logged in")
        return signed(ctx, user, session, token)
    old = (
        one(db, 'SELECT * FROM "Session" WHERE "tokenHash"=%s', (token_hash(token),))
        if token
        else None
    )
    if path == "/auth/refresh":
        try:
            require(old, 401, "Invalid session" if token else SIGN_IN)
            one(
                db,
                'SELECT id FROM "SessionFamily" WHERE id=%s FOR UPDATE',
                (old["familyId"],),
            )
            old = one(db, 'SELECT * FROM "Session" WHERE id=%s', (old["id"],))
            if old["revokedAt"]:
                revoke(db, old["familyId"])
                raise ApiError(401, "Session reuse detected", persist=True)
            user, _ = live(db, old["familyId"], old["userId"], old["credentialVersion"])
            db.execute(
                'UPDATE "Session" SET "revokedAt"=%s WHERE id=%s', (now(), old["id"])
            )
            token = secrets.token_hex(48)
            session = insert(
                db,
                "Session",
                tokenHash=token_hash(token),
                **{
                    k: old[k]
                    for k in (
                        "familyId",
                        "userId",
                        "credentialVersion",
                        "expiresAt",
                        "lastActivityAt",
                    )
                },
            )
            return signed(ctx, user, session, token)
        except ApiError as error:
            error.clear = True
            raise
    if path == "/auth/logout":
        families = {str(old["familyId"])} if old else set()
        try:
            families.add(claims(ctx.authorization)["sid"])
        except ApiError:
            pass
        for family in sorted(families):
            active = one(
                db,
                'SELECT u.name FROM "Session" s JOIN "User" u ON u.id=s."userId" WHERE s."familyId"=%s AND s."revokedAt" IS NULL AND s."expiresAt">%s',
                (family, now()),
            )
            revoke(db, family)
            ctx.disconnect("session:" + family)
            if active:
                ctx.alert(active["name"], "Logged out")
        ctx.cookie = ("", 0)
        return {"ok": True}
    user, session = ctx.user, ctx.session
    if path == "/auth/me":
        return public(db, user)
    if path == "/auth/activity":
        age = body.get("activityAgeMs", 0)
        require(
            set(body) <= {"activityAgeMs"} and type(age) is int and 0 <= age <= 15000
        )
        session = one(
            db,
            'UPDATE "Session" SET "lastActivityAt"=greatest("lastActivityAt",%s) WHERE id=%s RETURNING *',
            (now() - timedelta(milliseconds=age), session["id"]),
        )
    if path == "/auth/session" and ctx.method == "PATCH":
        minutes = body.get("idleTimeoutMinutes")
        require(
            set(body) == {"idleTimeoutMinutes"}
            and type(minutes) is int
            and minutes in (1, 3, 5, 15)
        )
        db.execute(
            'UPDATE "User" SET "idleTimeoutMinutes"=%s WHERE id=%s',
            (minutes, user["id"]),
        )
        user, session = live(
            db, session["familyId"], user["id"], user["credentialVersion"]
        )
        return dict(user=public(db, user), session=info(session, user))
    if path == "/auth/password":
        current = text_field(body, "currentPassword", 0, 200)
        new = text_field(body, "newPassword", 12, 128)
        require(
            verify_password(user["passwordHash"], current),
            400,
            "Current password is incorrect",
        )
        require(new != current, 400, "Choose a different password")
        require(
            not (user["mustChangePassword"] or "confirmPassword" in body)
            or new == body.get("confirmPassword"),
            400,
            "Passwords must match",
        )
        changed = db.execute(
            'UPDATE "User" SET "passwordHash"=%s,"mustChangePassword"=false,"credentialVersion"="credentialVersion"+1 WHERE id=%s AND "credentialVersion"=%s',
            (HASHER.hash(new), user["id"], user["credentialVersion"]),
        )
        require(changed.rowcount, 409, "Account changed")
        revoke_user(db, user["id"])
        audit(db, user, "PASSWORD_CHANGED", user["id"])
        ctx.disconnect(str(user["id"]))
        ctx.cookie = ("", 0)
        return {"ok": True}
    return {"session": info(session, user)}


def authorize(ctx):
    path, method = ctx.path, ctx.method
    if path in ("/auth/login", "/auth/refresh", "/auth/logout"):
        return
    ctx.user, ctx.session = authenticate(
        ctx.db, ctx.authorization, path.startswith("/auth/") and method != "GET"
    )
    user = ctx.user
    require(
        not user["mustChangePassword"]
        or path in ("/auth/me", "/auth/session", "/auth/activity", "/auth/password"),
        403,
        "Change your temporary password first",
    )
    if path.startswith("/auth/"):
        return
    key = path.split("/")[1]
    allowed_roles = {
        ("POST", "/tasks"): ROLES[:3],
        ("GET", "/assignment"): ROLES[:3],
        ("POST", "/departments"): ROLES[:2],
        ("GET", "/audit"): ROLES[:2],
        ("POST", "/users"): ROLES[:1],
        ("POST", "/users/{id}/reset-password"): ROLES[:1],
        ("GET", "/roles"): ROLES[:1],
        ("PUT", "/roles/{role}"): ROLES[:1],
        ("GET", "/health/database"): ROLES[:1],
    }
    require(
        user["role"] in allowed_roles.get((method, path), ROLES),
        403,
        "Permission denied",
    )
    if key == "health":
        return
    ctx.policy = role_policy(ctx.db, user["role"])
    needed = [
        {
            "dashboards": "overview",
            "users": "employees",
            "roles": "employees",
            "assignment": "tasks",
            "attachments": "tasks",
        }.get(key, key)
    ]
    if path == "/tasks/{id}/status" and ctx.body.get("status") in (
        "COMPLETED",
        "REJECTED",
    ):
        needed = ["approvals"]
    if key == "attachments" or (method == "GET" and path == "/tasks/{id}"):
        needed = ["approvals", "tasks"]
    require(
        set(needed).intersection(
            ctx.policy["modules" if method == "GET" else "modifyModules"]
        ),
        403,
        "Module access denied",
    )
