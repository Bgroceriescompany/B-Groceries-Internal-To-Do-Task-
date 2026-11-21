import type { Role } from "@prisma/client";
import { db } from "../../config/index.js";
export const modules = [
  "overview",
  "tasks",
  "approvals",
  "kpis",
  "departments",
  "employees",
  "reports",
  "notifications",
  "audit",
] as const;
export function available(role: Role) {
  return modules.filter(
    (m) => m !== "audit" || role === "ADMIN" || role === "DIRECTOR",
  );
}
export async function access(role: Role) {
  const allowed = available(role);
  if (role === "ADMIN") return allowed;
  const policy = await db.rolePolicy.findUnique({ where: { role } });
  return policy ? allowed.filter((m) => policy.modules.includes(m)) : allowed;
}
