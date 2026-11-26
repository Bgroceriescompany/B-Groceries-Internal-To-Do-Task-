import { logger } from "../config/index.js";

type TelegramAlert = {
  name: string;
  status:
    | "Logged in"
    | "Logged out"
    | "To do"
    | "In progress"
    | "In review"
    | "Completed"
    | "Changes requested"
    | "Due soon"
    | "Overdue";
  time: Date;
  kind: "New" | "Repeat";
  task?: { title: string; assignedBy: string; dueAt?: Date };
  comment?: string;
};

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Phnom_Penh",
  dateStyle: "medium",
  timeStyle: "medium",
});

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const statusEmoji: Record<TelegramAlert["status"], string> = {
  "Logged in": "🔓",
  "Logged out": "🔒",
  "To do": "📋",
  "In progress": "🚧",
  "In review": "🔍",
  Completed: "✅",
  "Changes requested": "📝",
  "Due soon": "⏰",
  Overdue: "⚠️",
};

export async function sendTelegramAlert(alert: TelegramAlert) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return;
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    logger.warn("Telegram bot token has an invalid format");
    return;
  }

  const lines = [
    `👤 Name: ${oneLine(alert.name)}`,
    `${statusEmoji[alert.status]} Task Status: ${alert.status}`,
    `🕒 Time: ${dateTime.format(alert.time)} (UTC+7)`,
    `${alert.kind === "Repeat" ? "🔁" : "🆕"} Alert: ${alert.kind}`,
  ];
  if (alert.task) {
    lines.push(`Task: ${oneLine(alert.task.title)}`);
    lines.push(`Assigned by: ${oneLine(alert.task.assignedBy)}`);
    if (alert.task.dueAt) {
      lines.push(`Due: ${dateTime.format(alert.task.dueAt)} (UTC+7)`);
    }
  }

  if (alert.comment?.trim())
    lines.push(`Review comment: ${oneLine(alert.comment)}`);
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: lines.join("\n"),
          link_preview_options: { is_disabled: true },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      },
    );
    await response.body?.cancel();
    if (!response.ok) {
      logger.warn({ status: response.status }, "Telegram rejected an alert");
    }
  } catch {
    logger.warn("Telegram alert could not be delivered");
  }
}
