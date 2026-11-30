import { createServer } from "node:http";
import { app } from "./app.js";
import { database, env, logger } from "./config/index.js";
import { processDueReminders } from "./jobs/maintenance.js";
import { setupSockets, io } from "./sockets/index.js";
const server = createServer(app);
setupSockets(server);
server.listen(env.PORT, () => logger.info({ port: env.PORT }, "API ready"));
let reminderJob: Promise<void> | undefined;
const reminderTimer =
  process.env.LOCAL_DUE_REMINDERS === "1"
    ? setInterval(() => {
        reminderJob ??= processDueReminders()
          .catch((err) => logger.error({ err }, "Task reminder check failed"))
          .finally(() => {
            reminderJob = undefined;
          });
      }, 60_000).unref()
    : undefined;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    clearInterval(reminderTimer);
    io?.close();
    server.close(() => {
      void Promise.resolve(reminderJob)
        .then(() => database.disconnect())
        .then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  });
