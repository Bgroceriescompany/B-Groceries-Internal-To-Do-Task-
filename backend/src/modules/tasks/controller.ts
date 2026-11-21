import type { RequestHandler } from "express";
import { z } from "zod";
import argon2 from "argon2";
import { db } from "../../config/index.js";
import { pageInput, taskInput, userInput } from "../../validators/index.js";
import {
  taskScope,
  taskInclude,
  taskRepository,
} from "../../repositories/tasks.js";
import { createTask, transition } from "../../services/tasks.js";
import { calculateKpis } from "../../services/kpis.js";
import { ensure } from "../../utils/errors.js";
const id = (value: unknown) => z.string().uuid().parse(value);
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
  const where = {
    AND: [
      taskScope(req.user),
      {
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
  res.status(201).json(await createTask(taskInput.parse(req.body), req.user));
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
