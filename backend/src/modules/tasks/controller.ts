import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { Prisma, Status } from "@prisma/client";
import type { Reader } from "../../config/read-routing.js";
import { db, database } from "../../config/index.js";
import { table } from "../../config/tables.js";
import { pageInput, taskInput } from "../../validators/index.js";
import {
  taskScopeSql,
  taskInclude,
  taskRepository,
} from "../../repositories/tasks.js";
import { createTask, transition } from "../../services/tasks.js";
import { ensure, HttpError } from "../../utils/errors.js";
import { validatedAttachment } from "./uploads.js";
const id = (value: unknown) => z.string().uuid().parse(value);
// Cambodia uses UTC+7 year-round. A work week begins on Monday at midnight.
export function weekStart(now: Date) {
  const offset = 7 * 3600000;
  const local = new Date(now.getTime() + offset);
  local.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - offset);
}
function taskFilters(req: Request, q: z.infer<typeof pageInput>) {
  const period = z.enum(["week", "all"]).default("all").parse(req.query.period);
  const now = new Date();
  const conditions = [taskScopeSql(req.user)];
  if (period === "week")
    conditions.push(
      Prisma.sql`t."createdAt" BETWEEN ${weekStart(now)} AND ${now}`,
    );
  if (req.query.overdue === "1")
    conditions.push(Prisma.sql`t.status <> 'COMPLETED' AND t."dueAt" < ${now}`);
  if (q.search)
    conditions.push(Prisma.sql`t.title ILIKE ${"%" + q.search + "%"}`);
  if (q.departmentId)
    conditions.push(Prisma.sql`t."departmentId" = ${q.departmentId}::uuid`);
  if (q.status)
    conditions.push(Prisma.sql`t.status = ${q.status}::${table("Status")}`);
  return Prisma.join(conditions, " AND ");
}
function taskOrder(q: z.infer<typeof pageInput>) {
  const field = {
    dueAt: Prisma.sql`t."dueAt"`,
    createdAt: Prisma.sql`t."createdAt"`,
    title: Prisma.sql`t.title`,
  }[q.sort];
  const direction = q.order === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  return Prisma.sql`${field} ${direction}, t.id`;
}
export const listTasks: RequestHandler = async (req, res) => {
  const q = pageInput.parse({
    ...req.query,
    ...(res.locals.approvals
      ? {
          status: z
            .enum(["IN_REVIEW", "COMPLETED", "REJECTED"])
            .catch("IN_REVIEW")
            .parse(req.query.status),
        }
      : {}),
  });
  // Select the same model fields as Prisma, including for databases with extra columns.
  const fields = Prisma.join(
    Object.values(Prisma.TaskScalarFieldEnum).map((field) =>
      Prisma.raw('t."' + field + '"'),
    ),
  );
  type ListItem = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;
  const list = (reader: Reader) => reader.$queryRaw<
    (Omit<ListItem, "department"> & {
      departmentName: string;
      departmentCreatedAt: Date;
      total: number;
    })[]
  >`
    WITH filtered AS NOT MATERIALIZED (
      SELECT ${fields} FROM ${table("Task")} t WHERE ${taskFilters(req, q)}
    ), page AS (
      SELECT t.* FROM filtered t ORDER BY ${taskOrder(q)} LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}
    )
    SELECT t.*,n.total, d.name AS "departmentName",d."createdAt" AS "departmentCreatedAt",
      json_build_object('id',a.id,'name',a.name,'email',a.email) AS assignee,
      json_build_object('id',c.id,'name',c.name) AS creator
    FROM (SELECT count(*)::int AS total FROM filtered) n LEFT JOIN page t ON true
    LEFT JOIN ${table("User")} a ON a.id=t."assigneeId" LEFT JOIN ${table("User")} c ON c.id=t."creatorId"
    LEFT JOIN ${table("Department")} d ON d.id=t."departmentId" ORDER BY ${taskOrder(q)}`;
  const rows = res.locals.approvals
    ? await list(db)
    : await database.read(req, list);
  const items = rows.flatMap(
    ({ total, departmentName, departmentCreatedAt, ...task }) =>
      task.id
        ? [
            {
              ...task,
              department: {
                id: task.departmentId,
                name: departmentName,
                createdAt: departmentCreatedAt,
              },
            },
          ]
        : [],
  );
  res.json({ items, total: rows[0].total, page: q.page, limit: q.limit });
};
export const taskBoard: RequestHandler = async (req, res) => {
  const q = pageInput.parse({ limit: 10, ...req.query });
  const statuses = Object.values(Status).filter(
    (s) =>
      (!q.status || s === q.status) &&
      (req.query.overdue !== "1" || s !== Status.COMPLETED),
  );
  const where = taskFilters(req, q);
  const pages = statuses.map((status) => ({
    status,
    page: pageInput.shape.page.parse(req.query["page_" + status] ?? q.page),
  }));
  type Card = {
    id: string;
    title: string;
    dueAt: Date;
    priority: string;
    assignee: { name: string };
    creator: { name: string };
    department: { name: string };
  };
  const columns = Object.fromEntries(
    pages.map(({ status, page }) => [
      status,
      { page, limit: q.limit, total: 0, items: [] as Card[] },
    ]),
  );
  if (pages.length) {
    const requested = pages.map(
      ({ status, page }) =>
        Prisma.sql`(${status}::${table("Status")},${(page - 1) * q.limit}::bigint)`,
    );
    const rows = await database.read(req, (reader) =>
      reader.$queryRaw<
        (Card & { status: Status; total: number; inPage: boolean })[]
      >(Prisma.sql`
      WITH requested(stage, skip) AS (VALUES ${Prisma.join(requested)}),
      ranked AS (
        SELECT t.id,t.status,r.skip,
          row_number() OVER (PARTITION BY t.status ORDER BY ${taskOrder(q)}) AS rn,
          count(*) OVER (PARTITION BY t.status)::integer AS total
        FROM ${table("Task")} t JOIN requested r ON t.status=r.stage
        WHERE ${where}
      )
      SELECT t.id,t.title,t."dueAt",t.priority,t.status,ranked.total,(rn > skip) AS "inPage",
        json_build_object('name',a.name) AS assignee,json_build_object('name',c.name) AS creator,
        json_build_object('name',d.name) AS department
      FROM ranked JOIN ${table("Task")} t ON t.id=ranked.id
      JOIN ${table("User")} a ON a.id=t."assigneeId" JOIN ${table("User")} c ON c.id=t."creatorId"
      JOIN ${table("Department")} d ON d.id=t."departmentId"
      WHERE rn=1 OR rn BETWEEN skip+1 AND skip+${q.limit}
      ORDER BY ranked.status,rn`),
    );
    // The first ranked row carries an exact total even beyond the last page.
    for (const { status, total, inPage, ...card } of rows) {
      columns[status].total = total;
      if (inPage) columns[status].items.push(card);
    }
  }
  res.json(columns);
};
export const getTask: RequestHandler = async (req, res) => {
  const task = await taskRepository.find(id(req.params.id), req.user);
  ensure(task, 404, "Task not found");
  res.json(task);
};
export const addTask: RequestHandler = async (req, res) => {
  let payload: unknown = req.body;
  if (req.is("multipart/form-data")) {
    const task = z.string().parse(req.body.task);
    try {
      payload = JSON.parse(task);
    } catch {
      throw new HttpError(400, "The task field must contain valid JSON");
    }
  }
  const input = taskInput.parse(payload);
  const reference = req.file && {
    ...validatedAttachment(req.file),
    contents: Uint8Array.from(req.file.buffer),
  };
  res.status(201).json(await createTask(input, req.user, reference));
};
export const changeTask: RequestHandler = async (req, res) => {
  const data = z
    .object({
      status: z.enum(["IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"]),
      comment: z.string().max(2000).default(""),
    })
    .parse(req.body);
  res.json(
    await transition(id(req.params.id), data.status, data.comment, req.user),
  );
};
