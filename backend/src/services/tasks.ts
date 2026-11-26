import type { Request } from "express";
import { z } from "zod";
import { db } from "../config/index.js";
import { taskInput } from "../validators/index.js";
import {
  createTaskAttachment,
  taskInclude,
  taskScope,
  type TaskAttachmentData,
} from "../repositories/tasks.js";
import { ensure } from "../utils/errors.js";
import { emitNotification } from "../sockets/index.js";
import { sendTelegramAlert } from "./telegram.js";

const telegramStatus = {
  IN_PROGRESS: "In progress",
  IN_REVIEW: "In review",
  COMPLETED: "Completed",
  REJECTED: "Changes requested",
} as const;

export async function createTask(
  input: z.infer<typeof taskInput>,
  actor: Request["user"],
  reference?: TaskAttachmentData,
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
    select: { name: true },
  });
  ensure(assignee, 400, "Assignee must belong to the task department");
  const result = await db.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: {
        ...input,
        startAt: input.startAt ? new Date(input.startAt) : null,
        dueAt: new Date(input.dueAt),
        creatorId: actor.id,
      },
      include: { creator: taskInclude.creator },
    });
    if (reference) await createTaskAttachment(tx, task.id, actor.id, reference);
    await tx.taskHistory.create({
      data: { taskId: task.id, actorId: actor.id, action: "CREATED" },
    });
    await tx.audit.create({
      data: { actorId: actor.id, action: "TASK_CREATED", entityId: task.id },
    });
    const notification = await tx.notification.create({
      data: {
        userId: task.assigneeId,
        taskId: task.id,
        message: `New task: ${task.title} (assigned by ${task.creator.name})`,
      },
    });
    return { task, notification };
  });
  emitNotification(result.task.assigneeId, result.notification);
  await sendTelegramAlert({
    name: assignee.name,
    status: "To do",
    time: result.task.createdAt,
    kind: "New",
    task: { title: result.task.title, assignedBy: result.task.creator.name },
  });
  return result.task;
}
export async function transition(
  id: string,
  status: keyof typeof telegramStatus,
  comment: string,
  actor: Request["user"],
) {
  const task = await db.task.findFirst({
    where: { id, ...taskScope(actor) },
    select: {
      id: true,
      title: true,
      status: true,
      assigneeId: true,
      departmentId: true,
      assignee: { select: { name: true } },
      creator: { select: { name: true } },
    },
  });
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
    const [updated] = await tx.task.updateManyAndReturn({
      where: { id, status: task.status },
      data: {
        status,
        completedAt: status === "COMPLETED" ? new Date() : null,
      },
    });
    ensure(updated, 409, "Task changed. Refresh and try again");
    const history = await tx.taskHistory.create({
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
    const notifications = recipients.length
      ? await tx.notification.createManyAndReturn({
          data: recipients.map((userId) => ({
            userId,
            taskId: task.id,
            message: task.title + ": " + status,
          })),
        })
      : [];
    return {
      notifications,
      time: history.createdAt,
      task: updated,
    };
  });
  result.notifications.forEach((n) => emitNotification(n.userId, n));
  await sendTelegramAlert({
    name: task.assignee.name,
    status: telegramStatus[status],
    time: result.time,
    kind: "New",
    task: { title: task.title, assignedBy: task.creator.name },
    ...(status === "REJECTED" ? { comment } : {}),
  });
  return result.task;
}
