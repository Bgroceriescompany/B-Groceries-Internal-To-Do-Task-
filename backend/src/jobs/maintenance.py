import logging
import os
import re
import smtplib
from datetime import timedelta
from email.message import EmailMessage

import httpx

from ..modules.tasks import TASK_FROM
from ..repositories.database import insert, one, pool, rows
from ..utils.dates import now


def telegram(
    name, status, title=None, creator=None, *, comment="", kind="New", due=None
):
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat = os.getenv("TELEGRAM_CHAT_ID", "").strip()
    if not chat or not re.fullmatch(r"\d+:[A-Za-z0-9_-]+", token):
        return

    def line(v):
        return " ".join(v.split())

    def local(dt):
        return (dt + timedelta(hours=7)).strftime("%d %b %Y, %H:%M:%S (UTC+7)")

    icons = {
        "Logged in": "🔓",
        "Logged out": "🔒",
        "To do": "📋",
        "In progress": "🚧",
        "In review": "🔍",
        "Completed": "✅",
        "Changes requested": "📝",
        "Due soon": "⏰",
        "Overdue": "⚠️",
    }
    parts = [
        f"👤 Name: {line(name)}",
        f"{icons[status]} Task Status: {status}",
        f"🕒 Time: {local(now())}",
        f"{'🆕' if kind == 'New' else '🔁'} Alert: {kind}",
    ]
    if title:
        parts.extend(["Task: " + line(title), "Assigned by: " + line(creator)])
    if due:
        parts.append("Due: " + local(due))
    if comment.strip():
        parts.append("Review comment: " + line(comment))
    try:
        r = httpx.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={
                "chat_id": chat,
                "text": "\n".join(parts),
                "link_preview_options": {"is_disabled": True},
            },
            timeout=3,
        )
        if not r.is_success:
            logging.warning("Telegram rejected a notification")
    except httpx.HTTPError:
        logging.warning("Telegram notification could not be delivered")


def maintenance(reminders_only=False):
    alerts = []
    with pool().connection() as db:
        if not one(db, "SELECT pg_try_advisory_xact_lock(1561676854) acquired")[
            "acquired"
        ]:
            return
        base = "SELECT t.*,a.name assignee,c.name creator" + TASK_FROM
        clock = now()
        pending = rows(
            db,
            base
            + """ WHERE t.status<>'COMPLETED' AND ((t."dueAt"<%s AND NOT t."overdueNotified") OR (t."dueAt" BETWEEN %s AND %s AND NOT t."reminderSent")) ORDER BY t."dueAt",t.id LIMIT 200 FOR UPDATE OF t SKIP LOCKED""",
            (clock, clock, clock + timedelta(days=1)),
        )
        for t in pending:
            overdue = t["dueAt"] < clock
            field = "overdueNotified" if overdue else "reminderSent"
            status = "Overdue" if overdue else "Due soon"
            db.execute(
                f'UPDATE "Task" SET "{field}"=true,"updatedAt"=%s WHERE id=%s',
                (clock, t["id"]),
            )
            insert(
                db,
                "Notification",
                taskId=t["id"],
                userId=t["assigneeId"],
                message=status + ": " + t["title"],
            )
            alerts.append(
                ((t["assignee"], status, t["title"], t["creator"]), {"due": t["dueAt"]})
            )
        if not reminders_only:
            recurring = rows(
                db,
                base
                + """ WHERE t.status='COMPLETED' AND t."recurrenceDays" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Task" child WHERE child."parentId"=t.id) LIMIT 1000 FOR UPDATE OF t SKIP LOCKED""",
            )
            for t in recurring:
                due = max(t["dueAt"], t["completedAt"] or clock) + timedelta(
                    days=t["recurrenceDays"]
                )
                child = insert(
                    db,
                    "Task",
                    **{
                        k: t[k]
                        for k in (
                            "title",
                            "description",
                            "assigneeId",
                            "creatorId",
                            "departmentId",
                            "priority",
                            "weight",
                            "recurrenceDays",
                        )
                    },
                    parentId=t["id"],
                    dueAt=due,
                    startAt=t["startAt"] + (due - t["dueAt"]) if t["startAt"] else None,
                    updatedAt=clock,
                )
                insert(
                    db,
                    "TaskHistory",
                    taskId=child["id"],
                    actorId=t["creatorId"],
                    action="RECURRING_TASK_CREATED",
                )
                insert(
                    db,
                    "Notification",
                    userId=t["assigneeId"],
                    taskId=child["id"],
                    message="Recurring task: " + t["title"],
                )
                alerts.append(
                    (
                        (t["assignee"], "To do", t["title"], t["creator"]),
                        {"kind": "Repeat"},
                    )
                )
    for args, kwargs in alerts:
        telegram(*args, **kwargs)
    if not reminders_only and os.getenv("SMTP_HOST"):
        mail_pending()


def mail_pending():
    for _ in range(100):
        with pool().connection() as db:
            n = one(
                db,
                'SELECT n.*,u.email,u.active FROM "Notification" n JOIN "User" u ON u.id=n."userId" WHERE n."emailedAt" IS NULL ORDER BY n."createdAt" LIMIT 1 FOR UPDATE OF n SKIP LOCKED',
            )
            if not n:
                return
            if n["active"]:
                port = int(os.getenv("SMTP_PORT") or "587")
                with (smtplib.SMTP_SSL if port == 465 else smtplib.SMTP)(
                    os.environ["SMTP_HOST"], port, timeout=10
                ) as smtp:
                    smtp.ehlo()
                    if port != 465 and smtp.has_extn("starttls"):
                        smtp.starttls()
                    if os.getenv("SMTP_USER"):
                        smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
                    msg = EmailMessage()
                    msg["Subject"] = "Bgroceries task notification"
                    msg["From"] = os.getenv("MAIL_FROM", "noreply@example.com")
                    msg["To"] = n["email"]
                    msg.set_content(n["message"])
                    smtp.send_message(msg)
            db.execute(
                'UPDATE "Notification" SET "emailedAt"=%s WHERE id=%s', (now(), n["id"])
            )


async def worker_loop():
    import asyncio
    import signal

    from bullmq import Queue, Worker

    connection = os.getenv("REDIS_URL", "redis://localhost:6379")
    queue = Queue("maintenance", {"connection": connection})
    opts = {
        "attempts": 5,
        "backoff": {"type": "exponential", "delay": 5000},
        "removeOnComplete": 100,
        "removeOnFail": 500,
    }

    async def tick(job, token):
        await asyncio.to_thread(maintenance)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))
    worker = None
    try:
        await queue.upsertJobScheduler(
            "every-minute", {"every": 60000}, "tick", {}, opts
        )
        worker = Worker(
            "maintenance", tick, {"connection": connection, "concurrency": 1}
        )
        await stop.wait()
    finally:
        if worker:
            await worker.close()
        await queue.close()


def run():
    import asyncio

    asyncio.run(worker_loop())


if __name__ == "__main__":
    run()
