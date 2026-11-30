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
  "about",
] as const;
export function available(role: Role) {
  return modules.filter(
    (m) => m !== "audit" || role === "ADMIN" || role === "DIRECTOR",
  );
}
export function editable(role: Role) {
  return modules.filter(
    (m) =>
      ["tasks", "departments", "employees", "notifications"].includes(m) ||
      (m === "approvals" && role !== "EMPLOYEE"),
  );
}
function defaultModify(role: Role) {
  return editable(role).filter(
    (m) =>
      (m !== "employees" || role === "ADMIN") &&
      (m !== "departments" || role === "DIRECTOR" || role === "ADMIN"),
  );
}
export async function permissions(role: Role) {
  return resolvePermissions(
    role,
    role === "ADMIN"
      ? null
      : await db.rolePolicy.findUnique({ where: { role } }),
  );
}
export function resolvePermissions(
  role: Role,
  policy: { modules: string[]; modifyModules: string[] } | null,
) {
  const allowed = available(role);
  if (role === "ADMIN")
    return { modules: allowed, modifyModules: editable(role) };
  const visible = policy
    ? allowed.filter((m) => policy.modules.includes(m))
    : allowed;
  const modify = policy ? policy.modifyModules : defaultModify(role);
  return {
    modules: visible,
    modifyModules: editable(role).filter(
      (m) => visible.includes(m) && modify.includes(m),
    ),
  };
}
export async function allPermissions() {
  const policies = await db.rolePolicy.findMany();
  return (["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"] as const).map(
    (role) => ({
      role,
      available: available(role),
      editable: editable(role),
      ...resolvePermissions(
        role,
        policies.find((row) => row.role === role) ?? null,
      ),
    }),
  );
}
