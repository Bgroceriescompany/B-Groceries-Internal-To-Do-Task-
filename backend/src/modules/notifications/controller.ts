import type { RequestHandler } from "express";
import { z } from "zod";
import { database, db } from "../../config/index.js";
import { pageInput } from "../../validators/index.js";
import { Prisma, type Notification } from "@prisma/client";
import { table } from "../../config/tables.js";
import { taskScopeSql } from "../../repositories/tasks.js";
const id = (value: unknown) => z.string().uuid().parse(value);
export const notifications: RequestHandler = async (req, res) => {
  const q = pageInput.parse(req.query);
  const includeCounts = req.query.includeCounts === "1";
  const canOpen = res.locals.modules.some((module: string) =>
    ["tasks", "approvals"].includes(module),
  );
  const owner = Prisma.sql`"userId"=${req.user.id}::uuid`;
  const counts = includeCounts
    ? Prisma.sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE NOT read)::int AS unread FROM ${table("Notification")} WHERE ${owner}`
    : Prisma.sql`SELECT 0 AS total, 0 AS unread`;
  const rows = await db.$queryRaw<
    (Notification & { total: number; unread: number })[]
  >`
    WITH page AS (SELECT id, "userId", "taskId", message, read, "emailedAt", "createdAt"
      FROM ${table("Notification")} WHERE ${owner} ORDER BY "createdAt" DESC,id DESC
      LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit})
    SELECT n.id,n."userId",n.message,n.read,n."emailedAt",n."createdAt",t.id AS "taskId",c.total,c.unread
    FROM (${counts}) c LEFT JOIN page n ON true
    LEFT JOIN ${table("Task")} t ON ${canOpen} AND t.id=n."taskId" AND ${taskScopeSql(req.user)}
    ORDER BY n."createdAt" DESC,n.id DESC`;
  const items = rows
    .filter((n) => n.id)
    .map(({ total, unread, ...notification }) => notification);
  res.json(
    includeCounts
      ? { items, total: rows[0].total, unread: rows[0].unread }
      : items,
  );
};
export const readNotification: RequestHandler = async (req, res) => {
  await database.write((primary) =>
    primary.notification.updateMany({
      where: { id: id(req.params.id), userId: req.user.id },
      data: { read: true },
    }),
  );
  res.json({ ok: true });
};
export const readAllNotifications: RequestHandler = async (req, res) => {
  const { count } = await db.notification.updateMany({
    where: { userId: req.user.id, read: false },
    data: { read: true },
  });
  res.json({ count });
};
