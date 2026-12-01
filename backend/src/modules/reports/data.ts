import type { Request } from "express";
import { db as primary } from "../../config/index.js";
import type { Reader } from "../../config/read-routing.js";
import { taskReportSummary } from "../kpis/aggregates.js";
import { calculateKpis } from "../../services/kpis.js";
import { taskScope } from "../../repositories/tasks.js";
import { positionKpis, visiblePositionRoster } from "../kpis/positions.js";
import { allPermissions } from "../roles/access.js";
export async function reportData(
  source: string,
  user: Request["user"],
  db: Reader = primary,
  page?: { skip: number; take: number },
  assigneeId?: string,
): Promise<{
  headers: string[];
  values: (string | number)[][];
  total?: number;
  summary?: ReturnType<typeof calculateKpis>;
}> {
  const scope = taskScope(user);
  const bounds = page
    ? {
        skip: Math.min(10000, page.skip),
        take: Math.min(page.take, Math.max(0, 10000 - page.skip)),
      }
    : { skip: 0, take: 10000 };
  const departmentId =
    user.departmentId ?? "00000000-0000-0000-0000-000000000000";
  if (source === "employees") {
    const where =
      user.role === "EMPLOYEE"
        ? { id: user.id }
        : user.role === "MANAGER"
          ? { departmentId }
          : {};
    const [rows, total] = await Promise.all([
      db.user.findMany({
        where,
        select: {
          name: true,
          email: true,
          role: true,
          active: true,
          position: true,
          department: { select: { name: true } },
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...bounds,
      }),
      page ? db.user.count({ where, take: 10000 }) : undefined,
    ]);
    return {
      total,
      headers: ["Name", "Email", "Department", "Position", "Role", "Active"],
      values: rows.map((r) => [
        r.name,
        r.email,
        r.department?.name ?? "",
        r.position ?? "",
        r.role,
        String(r.active),
      ]),
    };
  }
  if (source === "departments") {
    const rows = await db.department.findMany({
      where: ["EMPLOYEE", "MANAGER"].includes(user.role)
        ? { id: departmentId }
        : {},
      include: {
        _count: { select: { users: true } },
        tasks: {
          where: scope,
          select: {
            status: true,
            weight: true,
            dueAt: true,
            completedAt: true,
          },
        },
      },
      orderBy: { name: "asc" },
    });
    return {
      headers: [
        "Department",
        "Members",
        "Tasks",
        "Approved",
        "In review",
        "Overdue",
        "Completion %",
        "On time %",
        "Weighted score %",
      ],
      values: rows.map((r) => {
        const k = calculateKpis(r.tasks);
        return [
          r.name,
          r._count.users,
          k.total,
          k.completed,
          k.inReview,
          k.overdue,
          k.completionRate,
          k.onTimeRate,
          k.weightedScore,
        ];
      }),
    };
  }
  if (source === "notifications") {
    const [rows, total] = await Promise.all([
      db.notification.findMany({
        where: { userId: user.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...bounds,
      }),
      page
        ? db.notification.count({ where: { userId: user.id }, take: 10000 })
        : undefined,
    ]);
    return {
      total,
      headers: ["Date", "Message", "Read"],
      values: rows.map((r) => [
        r.createdAt.toISOString(),
        r.message,
        String(r.read),
      ]),
    };
  }
  if (source === "audit") {
    const [rows, total] = await Promise.all([
      db.audit.findMany({
        include: { actor: { select: { name: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...bounds,
      }),
      page ? db.audit.count({ take: 10000 }) : undefined,
    ]);
    return {
      total,
      headers: ["Date", "Actor", "Action", "Entity"],
      values: rows.map((r) => [
        r.createdAt.toISOString(),
        r.actor.name,
        r.action,
        r.entityId,
      ]),
    };
  }
  if (source === "roles")
    return {
      headers: ["Role", "Modules", "Modify"],
      values: (await allPermissions()).map((p) => [
        p.role,
        p.modules.join(", "),
        p.modifyModules.join(", "),
      ]),
    };
  if (source === "approvals") {
    const [rows, total] = await Promise.all([
      db.approval.findMany({
        where: { task: scope },
        include: {
          task: {
            select: {
              title: true,
              department: { select: { name: true } },
              assignee: { select: { name: true } },
            },
          },
          reviewer: { select: { name: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...bounds,
      }),
      page
        ? db.approval.count({ where: { task: scope }, take: 10000 })
        : undefined,
    ]);
    return {
      total,
      headers: [
        "Task",
        "Department",
        "Assignee",
        "Reviewer",
        "Decision",
        "Comment",
        "Date",
      ],
      values: rows.map((r) => [
        r.task.title,
        r.task.department.name,
        r.task.assignee.name,
        r.reviewer.name,
        r.decision,
        r.comment,
        r.createdAt.toISOString(),
      ]),
    };
  }
  const [tasks, summary] = await Promise.all([
    db.task.findMany({
      where:
        source === "personal"
          ? { AND: [scope, { assigneeId: user.id }] }
          : assigneeId
            ? { AND: [scope, { assigneeId }] }
            : scope,
      select: {
        departmentId: true,
        assigneeId: true,
        status: true,
        weight: true,
        dueAt: true,
        completedAt: true,
        title: source === "tasks",
        description: source === "tasks",
        priority: source === "tasks",
        startAt: source === "tasks",
        createdAt: source === "tasks",
        recurrenceDays: source === "tasks",
        department: { select: { name: true } },
        assignee: { select: { name: true, position: true } },
        creator: { select: { name: true } },
      },
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      ...(source === "tasks" ? (assigneeId ? page : bounds) : {}),
    }),
    source === "tasks" && page
      ? taskReportSummary(user, db, assigneeId)
      : undefined,
  ]);
  if (source === "positions") {
    const rows = positionKpis(tasks, await visiblePositionRoster(user, db));
    return {
      summary: calculateKpis(tasks),
      headers: [
        "Position",
        "People",
        "Assigned",
        "Approved",
        "In review",
        "Overdue",
        "On time %",
        "Weighted score %",
      ],
      values: rows.map((r) => [
        r.position ?? "Unassigned",
        r.headcount,
        r.total,
        r.completed,
        r.inReview,
        r.overdue,
        r.onTimeRate,
        r.weightedScore,
      ]),
    };
  }
  if (source === "personal") {
    const profile = await db.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { name: true, position: true },
    });
    const k = calculateKpis(tasks);
    return {
      summary: k,
      headers: [
        "Name",
        "Position",
        "Assigned",
        "Approved",
        "In review",
        "Overdue",
        "On time %",
        "Weighted score %",
      ],
      values: [
        [
          profile.name,
          profile.position ?? "",
          k.total,
          k.completed,
          k.inReview,
          k.overdue,
          k.onTimeRate,
          k.weightedScore,
        ],
      ],
    };
  }
  if (source === "tasks")
    return {
      total: summary?.total,
      summary: summary ?? calculateKpis(tasks),
      headers: [
        "Title",
        "Description",
        "Department",
        "Assignee",
        "Position",
        "Assigned by",
        "Status",
        "Priority",
        "Start date",
        "Due date",
        "Completed on",
        "Created on",
        "Weight",
        "Repeat (days)",
      ],
      values: tasks.map((t) => [
        t.title,
        t.description,
        t.department.name,
        t.assignee.name,
        t.assignee.position ?? "",
        t.creator.name,
        t.status,
        t.priority,
        t.startAt?.toISOString() ?? "",
        t.dueAt.toISOString(),
        t.completedAt?.toISOString() ?? "",
        t.createdAt.toISOString(),
        t.weight,
        t.recurrenceDays ?? "",
      ]),
    };
  const groups = new Map<string, typeof tasks>();
  for (const t of tasks) {
    const key = source === "overview" ? t.departmentId : t.assigneeId;
    const group = groups.get(key) ?? [];
    group.push(t);
    groups.set(key, group);
  }
  return {
    summary: calculateKpis(tasks),
    headers: [
      ...(source === "overview" ? ["Department"] : ["Name", "Position"]),
      "Total",
      "Approved",
      "In review",
      "Overdue",
      "Completion %",
      "On time %",
      "Weighted score %",
    ],
    values: [...groups.values()].map((group) => {
      const k = calculateKpis(group);
      return [
        ...(source === "overview"
          ? [group[0].department.name]
          : [group[0].assignee.name, group[0].assignee.position ?? ""]),
        k.total,
        k.completed,
        k.inReview,
        k.overdue,
        k.completionRate,
        k.onTimeRate,
        k.weightedScore,
      ];
    }),
  };
}
