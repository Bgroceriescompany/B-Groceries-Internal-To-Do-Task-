import { Prisma } from "@prisma/client";
import pg from "pg";
import { env } from "./index.js";

// Prisma qualifies model queries with the URL schema. Raw queries must do so too.
const schema = pg.escapeIdentifier(
  new URL(env.DATABASE_URL).searchParams.get("schema") ?? "public",
);
export function table(
  name:
    | "Session"
    | "SessionFamily"
    | "User"
    | "RolePolicy"
    | "Audit"
    | "Notification"
    | "Task"
    | "Status"
    | "Department",
) {
  return Prisma.raw(schema + "." + pg.escapeIdentifier(name));
}
