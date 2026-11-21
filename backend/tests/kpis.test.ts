import { describe, it, expect } from "vitest";
import { calculateKpis } from "../src/services/kpis.js";
import type { Task } from "@prisma/client";
describe("KPI calculations", () => {
  it("avoids dividing by zero", () => {
    expect(calculateKpis([])).toMatchObject({
      total: 0,
      completionRate: 0,
      onTimeRate: 0,
      weightedScore: 0,
    });
  });
  it("uses approval time and actual weights", () => {
    const tasks = [
      {
        status: "COMPLETED",
        weight: 3,
        dueAt: new Date("2026-01-10"),
        completedAt: new Date("2026-01-09"),
      },
      {
        status: "COMPLETED",
        weight: 1,
        dueAt: new Date("2026-01-10"),
        completedAt: new Date("2026-01-11"),
      },
      {
        status: "IN_PROGRESS",
        weight: 6,
        dueAt: new Date("2026-01-01"),
        completedAt: null,
      },
    ] as Task[];
    expect(calculateKpis(tasks)).toMatchObject({
      total: 3,
      completed: 2,
      overdue: 1,
      completionRate: 67,
      onTimeRate: 50,
      weightedScore: 40,
    });
  });
});
