import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { db, onVercel } from "../config/index.js";
import { processMaintenance } from "./maintenance.js";

export const runScheduledMaintenance: RequestHandler = async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!onVercel || !process.env.CRON_SECRET) {
    res.sendStatus(404);
    return;
  }

  const expected = Buffer.from(`Bearer ${process.env.CRON_SECRET}`);
  const received = Buffer.from(req.get("authorization") ?? "");
  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  ) {
    res.sendStatus(401);
    return;
  }

  await db.$transaction(
    async (tx) => {
      const [result] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(1561676854) AS locked
      `;
      if (result.locked) await processMaintenance();
    },
    { timeout: 55_000 },
  );
  res.sendStatus(204);
};
