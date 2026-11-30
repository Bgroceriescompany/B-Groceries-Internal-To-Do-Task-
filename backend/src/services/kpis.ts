import type { Task } from "@prisma/client";
export type KpiTask = Pick<Task, "status" | "weight" | "dueAt" | "completedAt">;
export function calculateKpis(tasks: readonly KpiTask[]) {
  let completed = 0,
    inReview = 0,
    overdue = 0,
    onTime = 0,
    totalWeight = 0,
    completedWeight = 0;
  const now = new Date();
  for (const task of tasks) {
    totalWeight += task.weight;
    if (task.status === "COMPLETED") {
      completed++;
      completedWeight += task.weight;
      if (task.completedAt && task.completedAt <= task.dueAt) onTime++;
    } else if (task.dueAt < now) overdue++;
    if (task.status === "IN_REVIEW") inReview++;
  }
  return kpiRates(
    tasks.length,
    completed,
    inReview,
    overdue,
    onTime,
    totalWeight,
    completedWeight,
  );
}
export function kpiRates(
  total: number,
  completed: number,
  inReview: number,
  overdue: number,
  onTime: number,
  totalWeight: number,
  completedWeight: number,
) {
  return {
    total,
    completed,
    inReview,
    overdue,
    completionRate: total ? Math.round((completed / total) * 100) : 0,
    onTimeRate: completed ? Math.round((onTime / completed) * 100) : 0,
    weightedScore: totalWeight
      ? Math.round((completedWeight / totalWeight) * 100)
      : 0,
  };
}
