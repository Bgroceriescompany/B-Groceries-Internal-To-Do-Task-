import type { RequestHandler } from "express";
import { z } from "zod";
import { db, database } from "../../config/index.js";
import { departmentGroups, summarize } from "../kpis/aggregates.js";
import { ensure } from "../../utils/errors.js";
const id = (value: unknown) => z.string().uuid().parse(value);
export const departments: RequestHandler = async (req, res) => {
  const scoped = req.user.role === "MANAGER" || req.user.role === "EMPLOYEE";
  const id = req.user.departmentId ?? "00000000-0000-0000-0000-000000000000";
  const [rows, groups, counts] = await database.read(req, (reader) =>
    Promise.all([
      reader.department.findMany({
        where: scoped ? { id } : {},
        orderBy: { name: "asc" },
      }),
      departmentGroups(req.user, reader),
      reader.user.groupBy({
        by: ["departmentId", "active"],
        where: scoped ? { departmentId: id } : {},
        _count: true,
      }),
    ]),
  );
  const byDepartment = new Map<string, typeof groups>();
  for (const group of groups) {
    const entries = byDepartment.get(group.departmentId) ?? [];
    entries.push(group);
    byDepartment.set(group.departmentId, entries);
  }
  const active = new Map(
    counts.filter((r) => r.active).map((r) => [r.departmentId, r._count]),
  );
  const inactive = new Map(
    counts.filter((r) => !r.active).map((r) => [r.departmentId, r._count]),
  );
  res.json(
    rows.map((row) => {
      const performance = summarize(byDepartment.get(row.id) ?? []);
      return {
        ...row,
        activeMembers: active.get(row.id) ?? 0,
        _count: {
          users: (active.get(row.id) ?? 0) + (inactive.get(row.id) ?? 0),
          tasks: performance.total,
        },
        performance,
      };
    }),
  );
};
export const renameDepartment: RequestHandler = async (req, res) => {
  const departmentId = id(req.params.id);
  if (["EMPLOYEE", "MANAGER"].includes(req.user.role))
    ensure(
      departmentId === req.user.departmentId,
      403,
      "Department access denied",
    );
  const data = z
    .object({ name: z.string().trim().min(2).max(100) })
    .parse(req.body);
  const [department] = await db.$transaction([
    db.department.update({ where: { id: departmentId }, data }),
    db.audit.create({
      data: {
        actorId: req.user.id,
        action: "DEPARTMENT_RENAMED",
        entityId: departmentId,
      },
    }),
  ]);
  res.json(department);
};
export const addDepartment: RequestHandler = async (req, res) => {
  const data = z
    .object({ name: z.string().trim().min(2).max(100) })
    .parse(req.body);
  res.status(201).json(
    await db.$transaction(async (tx) => {
      const department = await tx.department.create({ data });
      await tx.audit.create({
        data: {
          actorId: req.user.id,
          action: "DEPARTMENT_CREATED",
          entityId: department.id,
        },
      });
      return department;
    }),
  );
};
