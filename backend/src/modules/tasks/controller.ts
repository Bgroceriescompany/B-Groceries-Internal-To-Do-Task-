import type { RequestHandler } from "express";
import { z } from "zod";
import { db } from "../../config/index.js";
import { pageInput, taskInput } from "../../validators/index.js";
import {
  taskScope,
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
export const listTasks: RequestHandler = async (req, res) => {
  const period = z.enum(["week", "all"]).default("all").parse(req.query.period);
  const overdue = req.query.overdue === "1";
  const now = new Date();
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
  const where = {
    AND: [
      taskScope(req.user),
      ...(overdue
        ? [{ status: { not: "COMPLETED" as const }, dueAt: { lt: now } }]
        : []),
      {
        ...(period === "week"
          ? { createdAt: { gte: weekStart(now), lte: now } }
          : {}),
        title: { contains: q.search, mode: "insensitive" as const },
        ...(q.status ? { status: q.status } : {}),
        ...(q.departmentId ? { departmentId: q.departmentId } : {}),
      },
    ],
  };
  const [items, total] = await db.$transaction([
    db.task.findMany({
      where,
      include: taskInclude,
      skip: (q.page - 1) * q.limit,
      take: q.limit,
      orderBy: [{ [q.sort]: q.order }, { id: "asc" }],
    }),
    db.task.count({ where }),
  ]);
  res.json({ items, total, page: q.page, limit: q.limit });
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
