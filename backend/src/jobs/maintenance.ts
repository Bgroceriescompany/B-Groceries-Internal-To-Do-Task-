import nodemailer from "nodemailer";
import { db } from "../config/index.js";
import { sendTelegramAlert } from "../services/telegram.js";
const smtp = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_PORT === "465",
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
        : undefined,
    })
  : null;

export async function processDueReminders() {
  const now = new Date();
  const tasks = await db.task.findMany({
    where: {
      status: { not: "COMPLETED" },
      OR: [
        { dueAt: { lt: now }, overdueNotified: false },
        {
          dueAt: { gte: now, lte: new Date(now.getTime() + 86400000) },
          reminderSent: false,
        },
      ],
    },
    include: {
      assignee: { select: { name: true } },
      creator: { select: { name: true } },
    },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    take: 200,
  });
  for (const task of tasks) {
    const overdue = task.dueAt < now;
    const status = overdue ? "Overdue" : "Due soon";
    const notification = await db.$transaction(async (tx) => {
      const claimed = await tx.task.updateMany({
        where: {
          id: task.id,
          status: { not: "COMPLETED" },
          dueAt: task.dueAt,
          ...(overdue ? { overdueNotified: false } : { reminderSent: false }),
        },
        data: overdue ? { overdueNotified: true } : { reminderSent: true },
      });
      if (!claimed.count) return null;
      return tx.notification.create({
        data: {
          userId: task.assigneeId,
          taskId: task.id,
          message: status + ": " + task.title,
        },
      });
    });
    if (!notification) continue;
    await sendTelegramAlert({
      name: task.assignee.name,
      status,
      time: notification.createdAt,
      kind: "New",
      task: {
        title: task.title,
        assignedBy: task.creator.name,
        dueAt: task.dueAt,
      },
    });
  }
}

export async function processMaintenance() {
  await processDueReminders();
  const recurring = await db.task.findMany({
    where: { status: "COMPLETED", recurrenceDays: { not: null }, child: null },
    take: 1000,
  });
  for (const task of recurring) {
    const next = await db.$transaction(async (tx) => {
      const dueAt = new Date(
        Math.max(task.dueAt.getTime(), task.completedAt!.getTime()) +
          task.recurrenceDays! * 86400000,
      );
      const startAt = task.startAt
        ? new Date(
            task.startAt.getTime() + dueAt.getTime() - task.dueAt.getTime(),
          )
        : null;
      const [next] = await tx.task.createManyAndReturn({
        skipDuplicates: true,
        data: {
          title: task.title,
          description: task.description,
          assigneeId: task.assigneeId,
          creatorId: task.creatorId,
          departmentId: task.departmentId,
          priority: task.priority,
          weight: task.weight,
          recurrenceDays: task.recurrenceDays,
          parentId: task.id,
          startAt,
          dueAt,
        },
        include: {
          assignee: { select: { name: true } },
          creator: { select: { name: true } },
        },
      });
      if (!next) return null;
      await tx.taskHistory.create({
        data: {
          taskId: next.id,
          actorId: task.creatorId,
          action: "RECURRING_TASK_CREATED",
        },
      });
      await tx.notification.create({
        data: {
          userId: task.assigneeId,
          taskId: next.id,
          message: "Recurring task: " + task.title,
        },
      });
      return next;
    });
    if (!next) continue;
    await sendTelegramAlert({
      name: next.assignee.name,
      status: "To do",
      time: next.createdAt,
      kind: "Repeat",
      task: { title: next.title, assignedBy: next.creator.name },
    });
  }
  if (smtp) {
    const pending = await db.notification.findMany({
      where: { emailedAt: null },
      include: { user: true },
      take: 100,
    });
    for (const n of pending) {
      if (n.user.active)
        await smtp.sendMail({
          from: process.env.MAIL_FROM,
          to: n.user.email,
          subject: "Bgroceries task notification",
          text: n.message,
        });
      await db.notification.update({
        where: { id: n.id },
        data: { emailedAt: new Date() },
      });
    }
  }
}
