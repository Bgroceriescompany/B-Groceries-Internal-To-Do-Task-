import type { Request } from "express";
import { db } from "../../config/index.js";
import { calculateKpis } from "../../services/kpis.js";
import { taskScope } from "../../repositories/tasks.js";
import { positionKpis, visiblePositionRoster } from "../kpis/positions.js";
import { permissions } from "../roles/access.js";
export async function reportData(
  source: string,
  user: Request["user"],
): Promise<{
  headers: string[];
  values: (string | number)[][];
  summary?: ReturnType<typeof calculateKpis>;
}> {
  const scope = taskScope(user);
  const departmentId =
    user.departmentId ?? "00000000-0000-0000-0000-000000000000";
  if (source === "employees") {
    const rows = await db.user.findMany({
      where:
        user.role === "EMPLOYEE"
          ? { id: user.id }
          : user.role === "MANAGER"
            ? { departmentId }
            : {},
      include: { department: true },
      orderBy: { name: "asc" },
      take: 10000,
    });
    return {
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
      include: { _count: { select: { users: true } }, tasks: { where: scope } },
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
    const rows = await db.notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 10000,
    });
    return {
      headers: ["Date", "Message", "Read"],
      values: rows.map((r) => [
        r.createdAt.toISOString(),
        r.message,
        String(r.read),
      ]),
    };
  }
  if (source === "audit") {
    const rows = await db.audit.findMany({
      include: { actor: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 10000,
    });
    return {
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
      values: await Promise.all(
        (["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"] as const).map(
          async (r) => {
            const policy = await permissions(r);
            return [
              r,
              policy.modules.join(", "),
              policy.modifyModules.join(", "),
            ];
          },
        ),
      ),
    };
  if (source === "approvals") {
    const rows = await db.approval.findMany({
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
      orderBy: { createdAt: "desc" },
      take: 10000,
    });
    return {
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
  const tasks = await db.task.findMany({
    where:
      source === "personal" ? { AND: [scope, { assigneeId: user.id }] } : scope,
    include: {
      department: true,
      assignee: { select: { id: true, name: true, position: true } },
      creator: { select: { name: true } },
    },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    ...(source === "tasks" ? { take: 10000 } : {}),
  });
  if (source === "positions") {
    const rows = positionKpis(tasks, await visiblePositionRoster(user));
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
      summary: calculateKpis(tasks),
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
