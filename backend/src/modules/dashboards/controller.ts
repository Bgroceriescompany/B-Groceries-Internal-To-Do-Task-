import { database } from "../../config/index.js";
import type { RequestHandler } from "express";
import { dashboardGroups, summarize } from "../kpis/aggregates.js";
import { groupedPositions, visiblePositionRoster } from "../kpis/positions.js";
export const dashboard: RequestHandler = async (req, res) => {
  const [records, people] = await database.read(req, (reader) =>
    Promise.all([
      dashboardGroups(req.user, reader),
      visiblePositionRoster(req.user, reader),
    ]),
  );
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
  res.json({
    personal: {
      position: req.authSession.user.position,
      ...summarize(personal),
    },
    positions: groupedPositions(records, people, summarize),
    members: [...members].map(([id, tasks]) => ({
      id,
      name: tasks[0].assignee.name,
      position: tasks[0].assignee.position,
      ...summarize(tasks),
    })),
    ...summarize(records),
    departments: [...groups].map(([name, tasks]) => ({
      name,
      ...summarize(tasks),
    })),
    statuses: ["TODO", "IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"].map(
      (name) => ({
        name,
        value: records.reduce(
          (n, t) => n + (t.status === name ? t.count : 0),
          0,
        ),
      }),
    ),
  });
};
