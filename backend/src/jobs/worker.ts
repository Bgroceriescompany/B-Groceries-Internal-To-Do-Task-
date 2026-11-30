import { Queue, Worker } from "bullmq";
import { processMaintenance } from "./maintenance.js";
import { database, env, logger } from "../config/index.js";
const url = new URL(env.REDIS_URL);
const connection = {
  host: url.hostname,
  port: Number(url.port || 6379),
  password: url.password || undefined,
  maxRetriesPerRequest: null,
};
const queue = new Queue("maintenance", {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: 100,
    removeOnFail: 500,
  },
});
await queue.upsertJobScheduler(
  "every-minute",
  { every: 60000 },
  { name: "tick", data: {} },
);
const worker = new Worker("maintenance", processMaintenance, {
  connection,
  concurrency: 1,
});

worker.on("failed", (job, err) =>
  logger.error({ jobId: job?.id, err }, "Maintenance failed"),
);
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, async () => {
    await worker.close();
    await queue.close();
    await database.disconnect();
    process.exit(0);
  });
