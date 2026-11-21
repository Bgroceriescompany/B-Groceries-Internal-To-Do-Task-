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
export const audit: RequestHandler = async (req, res) => {
  const q = pageInput.parse(req.query);
  const [items, total] = await db.$transaction([
    db.audit.findMany({
      include: { actor: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: q.limit,
      skip: (q.page - 1) * q.limit,
    }),
    db.audit.count(),
  ]);
  res.json({ items, total, page: q.page, limit: q.limit });
};
