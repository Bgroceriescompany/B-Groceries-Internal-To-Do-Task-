import type { Task } from "@prisma/client";
export function calculateKpis(tasks: Task[]) {
  const done = tasks.filter((t) => t.status === "COMPLETED");
  const totalWeight = tasks.reduce((n, t) => n + t.weight, 0);
  return {
    total: tasks.length,
    completed: done.length,
    inReview: tasks.filter((t) => t.status === "IN_REVIEW").length,
    overdue: tasks.filter(
      (t) => t.status !== "COMPLETED" && t.dueAt < new Date(),
    ).length,
    completionRate: tasks.length
      ? Math.round((done.length / tasks.length) * 100)
      : 0,
    onTimeRate: done.length
      ? Math.round(
          (done.filter((t) => t.completedAt && t.completedAt <= t.dueAt)
            .length /
            done.length) *
            100,
        )
      : 0,
    weightedScore: totalWeight
      ? Math.round((done.reduce((n, t) => n + t.weight, 0) / totalWeight) * 100)
      : 0,
  };
}
