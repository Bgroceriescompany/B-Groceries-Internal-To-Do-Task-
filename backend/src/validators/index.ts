import { z } from "zod";
export const loginInput = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});
export const taskInput = z
  .object({
    title: z.string().trim().min(3).max(200),
    description: z.string().max(10000).default(""),
    assigneeId: z.string().uuid(),
    departmentId: z.string().uuid(),
    startAt: z.string().datetime().nullish(),
    dueAt: z.string().datetime(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
    weight: z.number().positive().max(100).default(1),
    recurrenceDays: z.number().int().min(1).max(365).nullable().optional(),
  })
  .refine(
    (task) =>
      !task.startAt || Date.parse(task.startAt) <= Date.parse(task.dueAt),
    { path: ["dueAt"], message: "Due date must be on or after the start date" },
  );
export const positionInput = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((value) => value || null);
export const userInput = z.object({
  position: positionInput,
  email: z.string().email(),
  name: z.string().trim().min(2).max(100),
  role: z.enum(["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"]),
  departmentId: z.string().uuid().nullable(),
});
export const pageInput = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().max(200).default(""),
  status: z
    .enum(["TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"])
    .optional(),
  departmentId: z.string().uuid().optional(),
  sort: z.enum(["dueAt", "createdAt", "title"]).default("dueAt"),
  order: z.enum(["asc", "desc"]).default("asc"),
});
