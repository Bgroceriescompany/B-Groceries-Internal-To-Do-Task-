import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { z } from "zod";
import { observePool } from "./performance.js";
import { PrismaClient } from "@prisma/client";

export function createDatabase(
  connectionString: string,
  target: "primary" | "replica" = "primary",
) {
  const url = new URL(connectionString);
  const schema = url.searchParams.get("schema") ?? "public";
  const pool = new pg.Pool({
    connectionString,
    max:
      target === "replica"
        ? z.coerce
            .number()
            .int()
            .min(1)
            .max(32)
            .default(2)
            .parse(process.env.DB_REPLICA_POOL_MAX)
        : z.coerce
            .number()
            .int()
            .min(2)
            .default(process.env.VERCEL === "1" ? 4 : 10)
            .parse(process.env.DB_POOL_MAX),
    idleTimeoutMillis: 60000,
    connectionTimeoutMillis: target === "replica" ? 1200 : 15000,
    ...(target === "replica" ? { query_timeout: 2500 } : {}),
    allowExitOnIdle: true,
  });
  observePool(pool, target);
  return new PrismaClient({
    adapter: new PrismaPg(pool, { schema, disposeExternalPool: true }),
  });
}
