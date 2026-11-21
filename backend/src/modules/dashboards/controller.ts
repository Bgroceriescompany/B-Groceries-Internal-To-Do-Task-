import type { RequestHandler } from "express";
import { db } from "../../config/index.js";
import { taskScope } from "../../repositories/tasks.js";
import { calculateKpis } from "../../services/kpis.js";
import { positionKpis, visiblePositionRoster } from "../kpis/positions.js";
export const dashboard: RequestHandler = async (req, res) => {
  const records = await db.task.findMany({
    where: taskScope(req.user),
    include: {
      department: true,
      assignee: { select: { name: true, position: true } },
    },
  });
  const groups = new Map<string, typeof records>();
  for (const t of records) {
    const list = groups.get(t.department.name) ?? [];
    list.push(t);
    groups.set(t.department.name, list);
  }
  const members = new Map<string, typeof records>();
  for (const task of records) {
    const group = members.get(task.assigneeId) ?? [];
    group.push(task);
    members.set(task.assigneeId, group);
  }
  const personal = records.filter((t) => t.assigneeId === req.user.id);
  const profile = await db.user.findUniqueOrThrow({
    where: { id: req.user.id },
    select: { position: true },
  });
  const people = await visiblePositionRoster(req.user);
  res.json({
    personal: { position: profile.position, ...calculateKpis(personal) },
    positions: positionKpis(records, people),
    members: [...members].map(([id, tasks]) => ({
      id,
      name: tasks[0].assignee.name,
      position: tasks[0].assignee.position,
      ...calculateKpis(tasks),
    })),
    ...calculateKpis(records),
    departments: [...groups].map(([name, tasks]) => ({
      name,
      ...calculateKpis(tasks),
    })),
    statuses: ["TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"].map(
      (name) => ({
        name,
        value: records.filter((t) => t.status === name).length,
      }),
    ),
  });
};
