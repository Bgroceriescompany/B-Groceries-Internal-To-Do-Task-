import type { RequestHandler } from "express";
import { z } from "zod";
import { db } from "../../config/index.js";
import { pageInput } from "../../validators/index.js";
import { taskScope } from "../../repositories/tasks.js";
const id = (value: unknown) => z.string().uuid().parse(value);
export const notifications: RequestHandler = async (req, res) => {
  const q = pageInput.parse(req.query);
  const where = { userId: req.user.id };
  const notifications = await db.notification.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (q.page - 1) * q.limit,
    take: q.limit,
  });
  const taskIds = notifications.flatMap((n) => (n.taskId ? [n.taskId] : []));
  const canOpen = res.locals.modules.some((module: string) =>
    ["tasks", "approvals"].includes(module),
  );
  const tasks =
    canOpen && taskIds.length
      ? await db.task.findMany({
          where: { AND: [taskScope(req.user), { id: { in: taskIds } }] },
          select: { id: true },
        })
      : [];
  const visibleIds = new Set(tasks.map((task) => task.id));
  const items = notifications.map((n) => ({
    ...n,
    taskId: n.taskId && visibleIds.has(n.taskId) ? n.taskId : null,
  }));
  if (req.query.includeCounts !== "1") {
    res.json(items);
    return;
  }
  const [total, unread] = await Promise.all([
    db.notification.count({ where }),
    db.notification.count({ where: { ...where, read: false } }),
  ]);
  res.json({ items, total, unread });
};
export const readNotification: RequestHandler = async (req, res) => {
  await db.notification.updateMany({
    where: { id: id(req.params.id), userId: req.user.id },
    data: { read: true },
  });
  res.json({ ok: true });
};
export const readAllNotifications: RequestHandler = async (req, res) => {
  const { count } = await db.notification.updateMany({
    where: { userId: req.user.id, read: false },
    data: { read: true },
  });
  res.json({ count });
};
