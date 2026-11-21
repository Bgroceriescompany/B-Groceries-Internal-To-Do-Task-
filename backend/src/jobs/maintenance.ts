import nodemailer from "nodemailer";
import { db } from "../config/index.js";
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

export async function processMaintenance() {
  const now = new Date();
  const tasks = await db.task.findMany({
    where: {
      status: { not: "COMPLETED" },
      OR: [
        { dueAt: { lt: now }, overdueNotified: false },
        {
          dueAt: { gte: now, lte: new Date(Date.now() + 86400000) },
          reminderSent: false,
        },
      ],
    },
    take: 200,
  });
  for (const task of tasks) {
    const overdue = task.dueAt < now;
    await db.$transaction(async (tx) => {
      const claimed = await tx.task.updateMany({
        where: {
          id: task.id,
          ...(overdue ? { overdueNotified: false } : { reminderSent: false }),
        },
        data: overdue ? { overdueNotified: true } : { reminderSent: true },
      });
      if (claimed.count)
        await tx.notification.create({
          data: {
            userId: task.assigneeId,
            message: (overdue ? "Overdue: " : "Due soon: ") + task.title,
          },
        });
    });
  }
  const recurring = await db.task.findMany({
    where: { status: "COMPLETED", recurrenceDays: { not: null }, child: null },
    take: 1000,
  });
  for (const task of recurring) {
    if (await db.task.findUnique({ where: { parentId: task.id } })) continue;
    await db.$transaction(async (tx) => {
      const dueAt = new Date(
        Math.max(task.dueAt.getTime(), task.completedAt!.getTime()) +
          task.recurrenceDays! * 86400000,
      );
      const next = await tx.task.create({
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
          dueAt,
        },
      });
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
          message: "Recurring task: " + task.title,
        },
      });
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
