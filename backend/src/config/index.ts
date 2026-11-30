import "dotenv/config";
import { z } from "zod";
import pino from "pino";
import { DatabaseRouting } from "./read-routing.js";
import { createOriginPolicy } from "./origins.js";
export const env = z
  .object({
    DATABASE_READ_URL: z.string().optional(),
    READ_REPLICA_ENABLED: z
      .enum(["true", "false", "1", "0"])
      .default(process.env.DATABASE_READ_URL ? "true" : "false")
      .transform((v) => v === "true" || v === "1"),
    DATABASE_URL: z.string().min(1),
    JWT_SECRET: z
      .string()
      .min(32)
      .refine(
        (value) => !value.startsWith("replace-with-"),
        "Replace the example JWT secret with a random secret",
      ),
    REDIS_URL: z.string().default("redis://localhost:6379"),
    CORS_ORIGINS: z.string().default("http://localhost:5173"),
    PORT: z.coerce.number().default(4000),
    NODE_ENV: z.string().default("development"),
  })
  .parse(process.env);
export const logger = pino({
  level: process.env.NODE_ENV === "test" ? "silent" : "info",
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    'res.headers["set-cookie"]',
    "password",
    "passwordHash",
    "token",
  ],
});
export const database = new DatabaseRouting(
  env.DATABASE_URL,
  env.DATABASE_READ_URL,
  env.READ_REPLICA_ENABLED,
  logger,
);
// Existing services, including all transaction and mutation paths, explicitly use the primary.
export const db = database.primary;
export const onVercel = process.env.VERCEL === "1";
export const { origins, isAllowedOrigin } = createOriginPolicy({
  corsOrigins: env.CORS_ORIGINS,
  onVercel,
  vercelHosts: [
    process.env.VERCEL_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.VERCEL_BRANCH_URL,
  ],
});
