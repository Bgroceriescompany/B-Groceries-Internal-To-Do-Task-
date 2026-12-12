import asyncio
from time import time

import psycopg
import socketio
from starlette.concurrency import run_in_threadpool

from ..middleware.http import origin_allowed
from ..repositories.database import pool
from ..services.security import authenticate, claims, role_policy
from ..validators.fields import ApiError, require

sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins=lambda origin, environ: origin_allowed(
        origin, environ.get("HTTP_HOST")
    ),
)
socket_users = {}


def socket_session(token):
    with pool().connection() as db:
        user, session = authenticate(db, "Bearer " + token)

        require(
            not user["mustChangePassword"]
            and "notifications" in role_policy(db, user["role"])["modules"],
            403,
        )
        return str(user["id"]), str(session["familyId"])


@sio.event
async def connect(sid, environ, auth):
    try:
        token = auth["token"]
        uid, family = await run_in_threadpool(socket_session, token)
        await sio.enter_room(sid, uid)
        await sio.enter_room(sid, "session:" + family)
        socket_users[sid] = asyncio.create_task(check_socket(sid, token))
        return True
    except (ApiError, TypeError, KeyError):
        return False


async def check_socket(sid, token):
    try:
        while True:
            delay = claims("Bearer " + token)["exp"] - time()
            await asyncio.sleep(max(0, min(5, delay)))
            await run_in_threadpool(socket_session, token)
    except (ApiError, psycopg.Error, TimeoutError):
        await sio.disconnect(sid)


@sio.event
async def disconnect(sid, reason=None):
    task = socket_users.pop(sid, None)
    if task and task is not asyncio.current_task():
        task.cancel()
