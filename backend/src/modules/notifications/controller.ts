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
export const notifications: RequestHandler = async (req, res) => {
  const q = pageInput.parse(req.query);
  res.json(
    await db.notification.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: "desc" },
      skip: (q.page - 1) * q.limit,
      take: q.limit,
    }),
  );
};
export const readNotification: RequestHandler = async (req, res) => {
  await db.notification.updateMany({
    where: { id: id(req.params.id), userId: req.user.id },
    data: { read: true },
  });
  res.json({ ok: true });
};
