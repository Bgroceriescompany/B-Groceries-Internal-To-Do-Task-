import "dotenv/config";
import { z } from "zod";
import pino from "pino";
import { createDatabase } from "./database.js";
export const env = z
  .object({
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
export const db = createDatabase(env.DATABASE_URL);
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
export const onVercel = process.env.VERCEL === "1";
export const origins = env.CORS_ORIGINS.split(",").map((x) => x.trim());
if (onVercel) {
  if (process.env.VERCEL_URL) origins.push(`https://${process.env.VERCEL_URL}`);
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL)
    origins.push(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
}
