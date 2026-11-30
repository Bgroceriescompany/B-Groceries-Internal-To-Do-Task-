import { Prisma } from "@prisma/client";
import type { Request } from "express";
import { db } from "../config/index.js";
export const taskScope = (user: Request["user"]) =>
  user.role === "EMPLOYEE"
    ? { assigneeId: user.id }
    : user.role === "MANAGER"
      ? {
          departmentId:
            user.departmentId ?? "00000000-0000-0000-0000-000000000000",
        }
      : {};
// The SQL readers alias Task as t and share the ORM's RBAC decision.
export function taskScopeSql(user: Request["user"]) {
  const scope = taskScope(user);
  if (scope.assigneeId)
    return Prisma.sql`t."assigneeId" = ${scope.assigneeId}::uuid`;
  if (scope.departmentId)
    return Prisma.sql`t."departmentId" = ${scope.departmentId}::uuid`;
  return Prisma.sql`TRUE`;
}
export const taskInclude = {
  assignee: { select: { id: true, name: true, email: true } },
  creator: { select: { id: true, name: true } },
  department: true,
} as const;
export type TaskAttachmentData = Omit<
  Prisma.AttachmentUncheckedCreateInput,
  "taskId"
>;
export async function createTaskAttachment(
  tx: Prisma.TransactionClient,
  taskId: string,
  actorId: string,
  data: TaskAttachmentData,
) {
  const attachment = await tx.attachment.create({
    data: { ...data, taskId },
    select: { id: true, name: true, mime: true, size: true },
  });
  await tx.audit.create({
    data: {
      actorId,
      action: "ATTACHMENT_CREATED",
      entityId: attachment.id,
    },
  });
  return attachment;
}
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
