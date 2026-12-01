import { Status, Prisma } from "@prisma/client";
import type { Request } from "express";
import type { Reader } from "../../config/read-routing.js";
import { table } from "../../config/tables.js";
import { taskScopeSql } from "../../repositories/tasks.js";
import { kpiRates } from "../../services/kpis.js";

type Counts = {
  status: Status;
  count: number;
  weight: number;
  onTime: number;
  overdue: number;
};
const totals = Prisma.sql`count(*)::int AS count, sum(t.weight) AS weight,
  count(*) FILTER (WHERE t.status='COMPLETED' AND t."completedAt" <= t."dueAt")::int AS "onTime",
  count(*) FILTER (WHERE t.status <> 'COMPLETED' AND t."dueAt" < (statement_timestamp() AT TIME ZONE 'UTC'))::int AS overdue`;
export async function taskReportSummary(
  user: Request["user"],
  reader: Reader,
  assigneeId?: string,
) {
  const rows = await reader.$queryRaw<Counts[]>`
    SELECT t.status,${totals} FROM (
      SELECT t.status,t.weight,t."dueAt",t."completedAt" FROM ${table("Task")} t WHERE ${taskScopeSql(user)}
      ${assigneeId ? Prisma.sql`AND t."assigneeId" = ${assigneeId}::uuid` : Prisma.empty}
      ORDER BY t."dueAt",t.id ${assigneeId ? Prisma.empty : Prisma.sql`LIMIT 10000`}
    ) t GROUP BY t.status`;
  return summarize(rows);
}
export function dashboardGroups(user: Request["user"], db: Reader) {
  return db.$queryRaw<
    (Counts & {
      department: { name: string };
      assigneeId: string;
      assignee: { name: string; position: string | null };
    })[]
  >`
    SELECT json_build_object('name',d.name) AS department,t."assigneeId",
      json_build_object('name',u.name,'position',u.position) AS assignee,t.status,${totals}
    FROM ${table("Task")} t JOIN ${table("Department")} d ON d.id=t."departmentId"
    JOIN ${table("User")} u ON u.id=t."assigneeId" WHERE ${taskScopeSql(user)}
    GROUP BY d.id,u.id,t."assigneeId",t.status`;
}
export function departmentGroups(user: Request["user"], db: Reader) {
  return db.$queryRaw<(Counts & { departmentId: string })[]>`
    SELECT t."departmentId",t.status,${totals} FROM ${table("Task")} t WHERE ${taskScopeSql(user)}
    GROUP BY t."departmentId",t.status`;
}
export function summarize(rows: Counts[]) {
  let total = 0,
    completed = 0,
    review = 0,
    overdue = 0,
    onTime = 0,
    weight = 0,
    completedWeight = 0;
  for (const row of rows) {
    total += row.count;
    overdue += row.overdue;
    onTime += row.onTime;
    weight += row.weight;
    if (row.status === "COMPLETED") {
      completed += row.count;
      completedWeight += row.weight;
    }
    if (row.status === "IN_REVIEW") review += row.count;
  }
  return kpiRates(
    total,
    completed,
    review,
    overdue,
    onTime,
    weight,
    completedWeight,
  );
}
