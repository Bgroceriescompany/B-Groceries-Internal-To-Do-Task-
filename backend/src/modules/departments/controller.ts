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
export const departments: RequestHandler = async (req, res) => {
  const rows = await db.department.findMany({
    where:
      req.user.role === "MANAGER" || req.user.role === "EMPLOYEE"
        ? {
            id: req.user.departmentId ?? "00000000-0000-0000-0000-000000000000",
          }
        : {},
    orderBy: { name: "asc" },
    include: {
      _count: { select: { users: true } },
      tasks: { where: taskScope(req.user) },
    },
  });
  res.json(
    rows.map(({ tasks, ...row }) => ({
      ...row,
      _count: { ...row._count, tasks: tasks.length },
      performance: calculateKpis(tasks),
    })),
  );
};
export const addDepartment: RequestHandler = async (req, res) => {
  const data = z
    .object({ name: z.string().trim().min(2).max(100) })
    .parse(req.body);
  res.status(201).json(
    await db.$transaction(async (tx) => {
      const department = await tx.department.create({ data });
      await tx.audit.create({
        data: {
          actorId: req.user.id,
          action: "DEPARTMENT_CREATED",
          entityId: department.id,
        },
      });
      return department;
    }),
  );
};
