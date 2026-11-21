import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { db } from "../config/index.js";
export const taskScope = (user: Request["user"]): Prisma.TaskWhereInput =>
  user.role === "EMPLOYEE"
    ? { assigneeId: user.id }
    : user.role === "MANAGER"
      ? {
          departmentId:
            user.departmentId ?? "00000000-0000-0000-0000-000000000000",
        }
      : {};
export const taskInclude = {
  assignee: { select: { id: true, name: true, email: true } },
  department: true,
} as const;
export const taskRepository = {
  find: (id: string, user: Request["user"]) =>
    db.task.findFirst({
      where: { AND: [{ id }, taskScope(user)] },
      include: {
        ...taskInclude,
        history: { orderBy: { createdAt: "desc" } },
        approvals: {
          include: { reviewer: { select: { name: true } } },
          orderBy: { createdAt: "desc" },
        },
        attachments: {
          select: { id: true, name: true, mime: true, size: true },
        },
      },
    }),
};
