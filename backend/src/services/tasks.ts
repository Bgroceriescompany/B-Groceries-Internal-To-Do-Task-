import type { Request } from "express";
import { z } from "zod";
import { db } from "../config/index.js";
import { taskInput } from "../validators/index.js";
import { taskRepository } from "../repositories/tasks.js";
import { ensure } from "../utils/errors.js";
import { emitNotification } from "../sockets/index.js";
export async function createTask(
  input: z.infer<typeof taskInput>,
  actor: Request["user"],
) {
  ensure(actor.role !== "EMPLOYEE", 403, "Permission denied");
  ensure(
    actor.role !== "MANAGER" || input.departmentId === actor.departmentId,
    403,
    "Department access denied",
  );
  const assignee = await db.user.findFirst({
    where: {
      id: input.assigneeId,
      active: true,
      departmentId: input.departmentId,
    },
  });
  ensure(assignee, 400, "Assignee must belong to the task department");
  const result = await db.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: { ...input, dueAt: new Date(input.dueAt), creatorId: actor.id },
    });
    await tx.taskHistory.create({
      data: { taskId: task.id, actorId: actor.id, action: "CREATED" },
    });
    await tx.audit.create({
      data: { actorId: actor.id, action: "TASK_CREATED", entityId: task.id },
    });
    const notification = await tx.notification.create({
      data: { userId: task.assigneeId, message: "New task: " + task.title },
    });
    return { task, notification };
  });
  emitNotification(result.task.assigneeId, result.notification);
  return result.task;
}
export async function transition(
  id: string,
  status: string,
  comment: string,
  actor: Request["user"],
) {
  const task = await taskRepository.find(id, actor);
  ensure(task, 404, "Task not found");
  const review = status === "COMPLETED" || status === "REJECTED";
  if (review) {
    ensure(
      ["ADMIN", "DIRECTOR", "MANAGER"].includes(actor.role) &&
        actor.id !== task.assigneeId,
      403,
      "An independent manager must review this task",
    );
    ensure(
      task.status === "IN_REVIEW",
      409,
      "Task must be submitted for review",
    );
  } else {
    ensure(
      task.assigneeId === actor.id || actor.role === "ADMIN",
      403,
      "Only the assignee may submit work",
    );
    ensure(
      (status === "IN_PROGRESS" &&
        ["TODO", "REJECTED"].includes(task.status)) ||
        (status === "IN_REVIEW" && task.status === "IN_PROGRESS"),
      409,
      "Invalid task transition",
    );
  }
  const result = await db.$transaction(async (tx) => {
    const changed = await tx.task.updateMany({
      where: { id, status: task.status },
      data: {
        status: status as any,
        completedAt: status === "COMPLETED" ? new Date() : null,
      },
    });
    ensure(changed.count === 1, 409, "Task changed. Refresh and try again");
    await tx.taskHistory.create({
      data: {
        taskId: id,
        actorId: actor.id,
        action: status + (comment ? ": " + comment : ""),
      },
    });
    if (review)
      await tx.approval.create({
        data: { taskId: id, reviewerId: actor.id, decision: status, comment },
      });
    await tx.audit.create({
      data: { actorId: actor.id, action: "TASK_" + status, entityId: id },
    });
    const recipients = review
      ? [task.assigneeId]
      : (
          await tx.user.findMany({
            where: {
              active: true,
              OR: [
                { role: { in: ["ADMIN", "DIRECTOR"] } },
                { role: "MANAGER", departmentId: task.departmentId },
              ],
              id: { not: actor.id },
            },
            select: { id: true },
          })
        ).map((u) => u.id);
    const notifications = await Promise.all(
      recipients.map((userId) =>
        tx.notification.create({
          data: { userId, message: task.title + ": " + status },
        }),
      ),
    );
    return { notifications, task: await tx.task.findUnique({ where: { id } }) };
  });
  result.notifications.forEach((n) => emitNotification(n.userId, n));
  return result.task;
}
