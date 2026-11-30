import type { Reader } from "../../config/read-routing.js";
import { db } from "../../config/index.js";
import type { Request } from "express";
import { calculateKpis, type KpiTask } from "../../services/kpis.js";
type AssignedTask = KpiTask & {
  assigneeId: string;
  assignee: { position: string | null };
};
export function positionKpis(
  tasks: AssignedTask[],
  people: { id: string; position: string | null }[],
) {
  return groupedPositions(tasks, people, calculateKpis);
}
export function groupedPositions<
  T extends Pick<AssignedTask, "assigneeId" | "assignee">,
>(
  tasks: T[],
  people: { id: string; position: string | null }[],
  summarize: (tasks: T[]) => ReturnType<typeof calculateKpis>,
) {
  const groups = new Map<
    string,
    { position: string | null; ids: Set<string>; tasks: T[] }
  >();
  function group(position: string | null) {
    const key = position?.trim().toLowerCase() || "";
    let value = groups.get(key);
    if (!value) {
      value = { position: position || null, ids: new Set(), tasks: [] };
      groups.set(key, value);
    }
    return value;
  }
  for (const person of people) group(person.position).ids.add(person.id);
  for (const task of tasks) {
    const g = group(task.assignee.position);
    g.tasks.push(task);
    g.ids.add(task.assigneeId);
  }
  return [...groups.values()]
    .map((g) => ({
      position: g.position,
      headcount: g.ids.size,
      ...summarize(g.tasks),
    }))
    .sort((a, b) => (a.position ?? "￿").localeCompare(b.position ?? "￿"));
}
export function visiblePositionRoster(
  user: Request["user"],
  reader: Reader = db,
) {
  const where =
    user.role === "EMPLOYEE"
      ? { id: user.id }
      : user.role === "MANAGER"
        ? {
            departmentId:
              user.departmentId ?? "00000000-0000-0000-0000-000000000000",
          }
        : {};
  return reader.user.findMany({
    where: { active: true, ...where },
    select: { id: true, position: true },
  });
}
