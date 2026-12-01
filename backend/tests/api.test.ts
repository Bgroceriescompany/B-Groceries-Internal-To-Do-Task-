import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
const enabled = process.env.INTEGRATION_TEST === "1";
describe.skipIf(!enabled)("PostgreSQL API integration", () => {
  let app: any, db: any;
  const suffix = randomUUID();
  const password = "IntegrationPassword!123";
  let department: any,
    other: any,
    admin: any,
    employee: any,
    manager: any,
    outsider: any,
    task: any;
  let adminToken = "",
    employeeToken = "",
    managerToken = "",
    outsideToken = "";
  const ids: string[] = [];
  beforeAll(async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    if (!new URL(process.env.DATABASE_URL!).pathname.endsWith("_test"))
      throw Error("Integration tests require a database ending in _test");
    ({ app } = await import("../src/app.js"));
    ({ db } = await import("../src/config/index.js"));
    department = await db.department.create({
      data: { name: "Test-" + suffix },
    });
    other = await db.department.create({ data: { name: "Other-" + suffix } });
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    for (const role of ["ADMIN", "EMPLOYEE", "MANAGER", "EMPLOYEE"]) {
      const u = await db.user.create({
        data: {
          name: role + " " + suffix,
          email: randomUUID() + "@test.local",
          passwordHash,
          role,
          departmentId: ids.length === 3 ? other.id : department.id,
        },
      });
      ids.push(u.id);
      if (ids.length === 1) admin = u;
      else if (ids.length === 2) employee = u;
      else if (ids.length === 3) manager = u;
      else outsider = u;
    }
    for (const [u, set] of [
      [admin, (v: string) => (adminToken = v)],
      [employee, (v: string) => (employeeToken = v)],
      [manager, (v: string) => (managerToken = v)],
      [outsider, (v: string) => (outsideToken = v)],
    ] as const) {
      const r = await request(app)
        .post("/api/auth/login")
        .send({ email: u.email, password });
      expect(r.status).toBe(200);
      set(r.body.accessToken);
    }
  }, 30000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!db) return;
    await db.audit.deleteMany({ where: { actorId: { in: ids } } });
    await db.task.deleteMany({ where: { creatorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.department.deleteMany({
      where: { id: { in: [department?.id, other?.id].filter(Boolean) } },
    });
    await db.$disconnect();
  });
  it("filters the member directory by department within the viewer's scope", async () => {
    const roster = (token: string, departmentId: string) =>
      request(app)
        .get("/api/users")
        .query({ departmentId, limit: 1 })
        .auth(token, { type: "bearer" })
        .expect(200);
    const own = await roster(adminToken, department.id);
    expect(own.body.total).toBe(3);
    expect(own.body.items).toHaveLength(1);
    const otherTeam = await roster(adminToken, other.id);
    expect(otherTeam.body.items[0].id).toBe(outsider.id);
    expect((await roster(managerToken, other.id)).body.total).toBe(0);
    expect((await roster(employeeToken, department.id)).body.items[0].id).toBe(
      employee.id,
    );
  });
  it("lets an admin edit a member, toggle access and issue a compulsory password reset", async () => {
    const { login } = await import("../src/services/auth.js");
    const member = await db.user.create({
      data: {
        name: "Test member",
        email: randomUUID() + "@test.local",
        passwordHash: employee.passwordHash,
        role: "EMPLOYEE",
        departmentId: other.id,
      },
    });
    ids.push(member.id);
    const url = "/api/users/" + member.id;
    const patch = (body: object) =>
      request(app).patch(url).auth(adminToken, { type: "bearer" }).send(body);
    const reset = (token: string) =>
      request(app)
        .post(url + "/reset-password")
        .auth(token, { type: "bearer" });
    const email = randomUUID() + "@test.local";
    await patch({ email: admin.email }).expect(409);
    const edited = await patch({
      name: "New name",
      email: email.toUpperCase(),
    }).expect(200);
    expect(edited.body).toMatchObject({ name: "New name", email });
    await expect(login(member.email, password)).rejects.toThrow();
    await patch({ active: false }).expect(200);
    await expect(login(email, password)).rejects.toThrow();
    await patch({ active: true }).expect(200);
    const signedIn = await login(email, password);
    await reset(managerToken).expect(403);
    const result = await reset(adminToken).expect(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.body.email).toBe(email);
    await request(app)
      .get("/api/auth/me")
      .auth(signedIn.accessToken, { type: "bearer" })
      .expect(401);
    await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", "refresh=" + signedIn.refresh)
      .expect(401);
    await expect(login(email, password)).rejects.toThrow();
    const next = await login(email, result.body.temporaryPassword);
    expect(next.user.mustChangePassword).toBe(true);
    await request(app)
      .get("/api/tasks")
      .auth(next.accessToken, { type: "bearer" })
      .expect(403);
    expect(
      await db.audit.count({
        where: {
          actorId: admin.id,
          entityId: member.id,
          action: "USER_PASSWORD_RESET",
        },
      }),
    ).toBe(1);
  });
  it("requires an employee to replace the generated credential before opening modules", async () => {
    const email = randomUUID() + "@test.local";
    const added = await request(app)
      .post("/api/users")
      .auth(adminToken, { type: "bearer" })
      .send({
        name: "New employee",
        email,
        departmentId: department.id,
        role: "EMPLOYEE",
      })
      .expect(201);
    ids.push(added.body.id);
    const temporary = added.body.temporaryPassword;
    expect(temporary.length).toBeGreaterThanOrEqual(12);
    const first = await request(app)
      .post("/api/auth/login")
      .send({ email, password: temporary })
      .expect(200);
    expect(first.body.user.mustChangePassword).toBe(true);
    const token = first.body.accessToken;
    await request(app)
      .get("/api/tasks")
      .auth(token, { type: "bearer" })
      .expect(403);
    const data = { currentPassword: temporary, newPassword: password };
    await request(app)
      .post("/api/auth/password")
      .auth(token, { type: "bearer" })
      .send({ ...data, confirmPassword: "wrong" })
      .expect(400);
    await request(app)
      .post("/api/auth/password")
      .auth(token, { type: "bearer" })
      .send({ ...data, confirmPassword: password })
      .expect(200);
    await request(app)
      .get("/api/tasks")
      .auth(token, { type: "bearer" })
      .expect(401);
    await request(app)
      .post("/api/auth/login")
      .send({ email, password: temporary })
      .expect(401);
    const again = await request(app)
      .post("/api/auth/login")
      .send({ email, password })
      .expect(200);
    expect(again.body.user.mustChangePassword).toBe(false);
    const nextPassword = password + "Next";
    const change = (confirmPassword: string) =>
      request(app)
        .post("/api/auth/password")
        .auth(again.body.accessToken, { type: "bearer" })
        .send({ currentPassword: password, newPassword: nextPassword, confirmPassword });
    await change(password).expect(400);
    await change(nextPassword).expect(200);
  });
  it("enforces module policies for existing sessions and report exports", async () => {
    const prev = await db.rolePolicy.findUnique({ where: { role: "MANAGER" } });
    try {
      await request(app)
        .put("/api/roles/MANAGER")
        .auth(adminToken, { type: "bearer" })
        .send({ modules: ["reports", "approvals"] })
        .expect(200);
      await request(app)
        .get("/api/tasks/")
        .auth(managerToken, { type: "bearer" })
        .expect(403);
      await request(app).get("/api/TASKS/BOARD/").auth(managerToken,{type:"bearer"}).expect(403);
      await request(app)
        .get("/api/reports/csv?module=tasks")
        .auth(managerToken, { type: "bearer" })
        .expect(403);
      await request(app)
        .get("/api/reports/csv?module=approvals")
        .auth(managerToken, { type: "bearer" })
        .expect(200);
      await request(app)
        .get("/api/approvals?status=COMPLETED")
        .auth(managerToken, { type: "bearer" })
        .expect(200);
    } finally {
      if (prev)
        await db.rolePolicy.update({
          where: { role: "MANAGER" },
          data: { modules: prev.modules, modifyModules: prev.modifyModules },
        });
      else await db.rolePolicy.deleteMany({ where: { role: "MANAGER" } });
    }
  });
  it("applies hidden, view and modify to a signed-in manager within department scope", async () => {
    const prev = await db.rolePolicy.findUnique({ where: { role: "MANAGER" } });
    const update = (modifyModules: string[]) =>
      request(app)
        .put("/api/roles/MANAGER")
        .auth(adminToken, { type: "bearer" })
        .send({
          modules: ["departments", "employees", "tasks"],
          modifyModules,
        });
    const rename = (id: string) =>
      request(app)
        .patch("/api/departments/" + id)
        .auth(managerToken, { type: "bearer" })
        .send({ name: department.name });
    try {
      await update([]).expect(200);
      await update(["approvals"]).expect(400);
      const me = await request(app)
        .get("/api/auth/me")
        .auth(managerToken, { type: "bearer" })
        .expect(200);
      expect(me.body.modules).not.toContain("overview");
      expect(me.body.modifyModules).toEqual([]);
      const rows = await request(app)
        .get("/api/departments")
        .auth(managerToken, { type: "bearer" })
        .expect(200);
      expect(rows.body.map((r: any) => r.id)).toEqual([department.id]);
      expect(rows.body[0].activeMembers).toBe(
        await db.user.count({
          where: { departmentId: department.id, active: true },
        }),
      );
      await rename(department.id).expect(403);
      await request(app)
        .post("/api/tasks")
        .auth(managerToken, { type: "bearer" })
        .send({})
        .expect(403);
      await update(["departments", "employees"]).expect(200);
      await rename(department.id).expect(200);
      await rename(other.id).expect(403);
      await request(app)
        .patch("/api/users/" + employee.id)
        .auth(managerToken, { type: "bearer" })
        .send({ role: "ADMIN" })
        .expect(403);
      await request(app)
        .patch("/api/users/" + employee.id)
        .auth(managerToken, { type: "bearer" })
        .send({ position: employee.position })
        .expect(200);
    } finally {
      if (prev)
        await db.rolePolicy.update({
          where: { role: "MANAGER" },
          data: { modules: prev.modules, modifyModules: prev.modifyModules },
        });
      else await db.rolePolicy.deleteMany({ where: { role: "MANAGER" } });
    }
  });
  it("shows open tasks and only recent approvals in the default view", async () => {
    const old = new Date(Date.now() - 8 * 86400000);
    const search = "Weekly records " + suffix;
    const base = {
      assigneeId: employee.id,
      creatorId: manager.id,
      departmentId: department.id,
      dueAt: new Date(Date.now() - 3600000),
    };
    await db.task.createMany({
      data: [
        { ...base, title: search + " old", createdAt: old },
        {
          ...base,
          title: search + " archived",
          createdAt: old,
          status: "COMPLETED",
          completedAt: old,
        },
        {
          ...base,
          title: search + " new",
          createdAt: old,
          completedAt: new Date(),
          status: "COMPLETED",
        },
      ],
    });
    try {
      const list = (params: object) =>
        request(app)
          .get("/api/tasks")
          .query({ search, ...params })
          .auth(managerToken, { type: "bearer" })
          .expect(200);
      expect(
        (await list({ period: "week" })).body.items
          .map((r: any) => r.title)
          .sort(),
      ).toEqual([search + " new", search + " old"]);
      expect((await list({ period: "week", status: "TODO" })).body.total).toBe(
        1,
      );
      expect((await list({ period: "all" })).body.total).toBe(3);
      expect(
        (await list({ period: "all", overdue: "1" })).body.items.map(
          (r: any) => r.title,
        ),
      ).toEqual([search + " old"]);
      const report = await request(app)
        .get("/api/reports/csv?module=tasks")
        .auth(managerToken, { type: "bearer" })
        .expect(200);
      expect(report.text).toContain(search + " archived");
    } finally {
      await db.task.deleteMany({
        where: { creatorId: manager.id, title: { startsWith: search } },
      });
    }
  });
  it("matches scoped board columns to list filters, independent pages and totals", async () => {
    const search = "Board " + suffix;
    const base = {
      title: search,
      dueAt: new Date(Date.now() - 60000),
      assigneeId: employee.id,
      departmentId: department.id,
      creatorId: manager.id,
    };
    await db.task.createMany({
      data: [
        { ...base, title: search + " one" },
        { ...base, title: search + " two" },
        { ...base, status: "IN_PROGRESS" },
        { ...base, status: "COMPLETED" },
        {
          ...base,
          title: search + " other",
          assigneeId: outsider.id,
          departmentId: other.id,
        },
      ],
    });
    const get = (url: string, token: string, params: object) =>
      request(app)
        .get("/api/" + url)
        .auth(token, { type: "bearer" })
        .query({ search, limit: 1, order: "desc", sort: "title", ...params })
        .expect(200);
    try {
      for (const token of [
        managerToken,
        employeeToken,
        outsideToken,
        adminToken,
      ]) {
        const { body } = await get("tasks/board", token, {
          page_TODO: 2,
          page_COMPLETED: 50,
        });
        for (const status of ["TODO", "IN_PROGRESS", "COMPLETED", "REJECTED"]) {
          const col = body[status];
          const list = await get("tasks", token, { status, page: col.page });
          expect(col.total).toBe(list.body.total);
          expect(col.items.map((r: any) => r.id)).toEqual(
            list.body.items.map((r: any) => r.id),
          );
        }
      }
      const { taskInclude } = await import("../src/repositories/tasks.js");
      const expected = await db.task.findMany({
        where: { departmentId: department.id, title: { startsWith: search } },
        include: taskInclude,
        orderBy: [{ title: "desc" }, { id: "asc" }],
      });
      expect(
        (await get("tasks", managerToken, { limit: 20 })).body.items,
      ).toEqual(JSON.parse(JSON.stringify(expected)));
      const {reportData}=await import("../src/modules/reports/data.js");
      const full=await reportData("tasks",manager);
      const preview=await request(app).get("/api/reports/preview").auth(managerToken,{type:"bearer"}).query({module:"tasks",page:2,limit:1}).expect(200);
      expect(preview.body.rows).toEqual(full.values.slice(1,2));
      expect(preview.body.summary).toEqual(full.summary);
      const { calculateKpis } = await import("../src/services/kpis.js");
      const all = await db.task.findMany({
        where: { departmentId: department.id },
      });
      const dashboard = await request(app)
        .get("/api/dashboards")
        .auth(managerToken, { type: "bearer" })
        .expect(200);
      expect(dashboard.body).toMatchObject(calculateKpis(all));
      const overdue = await get("tasks/board", managerToken, {
        period: "week",
        overdue: 1,
      });
      expect(overdue.body.COMPLETED).toBeUndefined();
      expect(overdue.body.TODO.total).toBe(2);
      expect(
        (await get("tasks/board", managerToken, { departmentId: other.id }))
          .body.TODO.total,
      ).toBe(0);
      await request(app)
        .get("/api/tasks/board?page_TODO=0")
        .auth(managerToken, { type: "bearer" })
        .expect(400);
    } finally {
      await db.task.deleteMany({
        where: { creatorId: manager.id, title: { startsWith: search } },
      });
    }
  });
  it("paginates report previews with the export's scope and totals",async()=>{
    const {reportData}=await import("../src/modules/reports/data.js");
    for(const source of ["tasks","employees","notifications","audit","approvals"]){
      const full=await reportData(source,admin);
      const preview=await request(app).get("/api/reports/preview").auth(adminToken,{type:"bearer"}).query({module:source,page:2,limit:1}).expect(200);
      expect(preview.body.total).toBe(full.values.length);
      expect(preview.body.rows).toEqual(full.values.slice(1,2));
      expect(preview.body.summary).toEqual(full.summary);
    }
  });
  it("exports every business module", async () => {
    for (const source of [
      "tasks",
      "approvals",
      "overview",
      "kpis",
      "departments",
      "employees",
      "notifications",
      "audit",
      "roles",
    ]) {
      const report = await request(app)
        .get("/api/reports/csv?module=" + source)
        .auth(adminToken, { type: "bearer" })
        .expect(200);
      expect(report.headers["content-disposition"]).toContain(source + ".csv");
    }
  });
  it("tracks job positions within the viewer's scope and allows an admin to set their own position", async () => {
    await request(app)
      .patch("/api/users/" + admin.id)
      .auth(adminToken, { type: "bearer" })
      .send({ position: "Operations Lead" })
      .expect(200);
    await request(app)
      .patch("/api/users/" + admin.id)
      .auth(adminToken, { type: "bearer" })
      .send({ position: "Lead", role: "EMPLOYEE" })
      .expect(400);
    await request(app)
      .patch("/api/users/" + employee.id)
      .auth(adminToken, { type: "bearer" })
      .send({ position: "Cashier" })
      .expect(200);
    await db.user.update({
      where: { id: outsider.id },
      data: { position: "Private external position" },
    });
    const report = await request(app)
      .get("/api/kpis")
      .auth(managerToken, { type: "bearer" })
      .expect(200);
    expect(report.body.positions).toContainEqual(
      expect.objectContaining({ position: "Cashier", headcount: 1, total: 0 }),
    );
    expect(report.body.positions.map((r: any) => r.position)).not.toContain(
      "Private external position",
    );
    const me = await request(app)
      .get("/api/kpis")
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(me.body.personal.position).toBe("Cashier");
    expect(me.body.positions).toHaveLength(1);
    for (const source of ["personal", "positions"]) {
      const csv = await request(app)
        .get("/api/reports/csv?module=" + source)
        .auth(employeeToken, { type: "bearer" })
        .expect(200);
      expect(csv.text).toContain("Cashier");
      expect(csv.text).not.toContain("Private external position");
    }
  });
  it("requires authentication", async () => {
    expect((await request(app).get("/api/tasks")).status).toBe(401);
  });
  it("rejects invalid credentials", async () => {
    expect(
      (
        await request(app)
          .post("/api/auth/login")
          .send({ email: employee.email, password: "wrong" })
      ).status,
    ).toBe(401);
  });
  it("rejects disallowed origins", async () => {
    expect(
      (
        await request(app)
          .post("/api/auth/login")
          .set("Origin", "https://evil.example")
          .send({ email: employee.email, password })
      ).status,
    ).toBe(403);
  });
  it("validates requests", async () => {
    expect(
      (
        await request(app)
          .post("/api/tasks")
          .auth(adminToken, { type: "bearer" })
          .send({ title: "x" })
      ).status,
    ).toBe(400);
  });
  it("prevents employee assignments", async () => {
    expect(
      (
        await request(app)
          .post("/api/tasks")
          .auth(employeeToken, { type: "bearer" })
          .send({})
      ).status,
    ).toBe(403);
  });
  it("creates a task and audit transaction", async () => {
    const startAt = new Date().toISOString();
    const dueAt = new Date(Date.now() + 86400000).toISOString();
    const input = {
      title: "Integration task " + suffix,
      assigneeId: employee.id,
      departmentId: department.id,
      dueAt,
      weight: 3,
    };
    await request(app)
      .post("/api/tasks")
      .auth(adminToken, { type: "bearer" })
      .send({
        ...input,
        startAt: new Date(Date.now() + 172800000).toISOString(),
      })
      .expect(400);
    const r = await request(app)
      .post("/api/tasks")
      .auth(adminToken, { type: "bearer" })
      .send({ ...input, startAt });
    expect(r.status).toBe(201);
    task = r.body;
    expect(task).toMatchObject({ startAt, dueAt, completedAt: null });
    expect(task.creator).toEqual({ id: admin.id, name: admin.name });
    expect(await db.audit.count({ where: { entityId: task.id } })).toBe(1);
  });
  it("isolates employee data", async () => {
    const r = await request(app)
      .get("/api/tasks/" + task.id)
      .auth(outsideToken, { type: "bearer" });
    expect(r.status).toBe(404);
    const list = await request(app)
      .get("/api/tasks")
      .auth(outsideToken, { type: "bearer" });
    expect(list.body.items).toHaveLength(0);
  });
  it("previews detailed task reports with the same scoped data as exports", async () => {
    const query = { module: "tasks", limit: 1 };
    const preview = await request(app)
      .get("/api/reports/preview")
      .query(query)
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(preview.body.total).toBe(1);
    expect(preview.body.summary.total).toBe(1);
    const row = Object.fromEntries(
      preview.body.headers.map((header: string, i: number) => [
        header,
        preview.body.rows[0][i],
      ]),
    );
    expect(row).toMatchObject({
      Title: task.title,
      "Assigned by": admin.name,
      "Start date": task.startAt,
      "Due date": task.dueAt,
      Position: "Cashier",
    });
    const next = await request(app)
      .get("/api/reports/preview")
      .query({ ...query, page: 2 })
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(next.body.rows).toEqual([]);
    const csv = await request(app)
      .get("/api/reports/csv?module=tasks")
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(csv.text).toContain('"Assigned by"');
    expect(csv.text).toContain('"Start date (UTC+7)"');
    const localStart = new Date(Date.parse(task.startAt) + 7 * 3600000);
    expect(csv.text).toContain(
      localStart.toISOString().slice(0, 19).replace("T", " "),
    );
    const outsider = await request(app)
      .get("/api/reports/preview")
      .query(query)
      .auth(outsideToken, { type: "bearer" })
      .expect(200);
    expect(outsider.body.rows).toEqual([]);
  });
  it("filters task report totals, rows and exports by assignee within the viewer's scope", async () => {
    const params = { module: "tasks", assigneeId: employee.id };
    const get = (path: string, token: string, query = params) =>
      request(app).get("/api/reports/" + path).query(query).auth(token, { type: "bearer" }).expect(200);
    expect((await get("preview", adminToken)).body).toMatchObject({total: 1, summary: {total: 1}});
    expect((await get("preview", adminToken, {...params, assigneeId: outsider.id})).body).toMatchObject({rows: [], total: 0, summary: {total: 0}});
    expect((await get("preview", outsideToken)).body.rows).toEqual([]);
    expect((await get("csv", managerToken)).text).toContain(task.title);
    expect((await get("csv", outsideToken)).text).not.toContain(task.title);
    const people = (await get("assignees", managerToken)).body;
    expect(people.map((p: any) => p.id)).toContain(employee.id);
    expect(people.map((p: any) => p.id)).not.toContain(outsider.id);
  });
  it("links visible task notifications and marks every page read only for the signed-in user", async () => {
    const conflict = await db.notification.create({
      data: {
        userId: outsider.id,
        taskId: task.id,
        message: "Out-of-scope test link",
      },
    });
    await db.notification.createMany({
      data: ["Reminder one", "Reminder two"].map((message) => ({
        userId: employee.id,
        taskId: task.id,
        message,
      })),
    });
    const query = { includeCounts: 1, page: 1, limit: 1 };
    const first = await request(app)
      .get("/api/notifications")
      .query(query)
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0].taskId).toBe(task.id);
    expect(first.body.unread).toBe(3);
    const badge = await request(app).get("/api/notifications/unread").auth(employeeToken,{type:"bearer"}).expect(200);
    expect(badge.body).toEqual({unread:first.body.unread});
    const empty = await request(app).get("/api/notifications").query({...query,page:999}).auth(employeeToken,{type:"bearer"}).expect(200);
    expect(empty.body).toEqual({items:[],unread:first.body.unread,total:first.body.total});
    const outOfScope = await request(app)
      .get("/api/notifications")
      .query(query)
      .auth(outsideToken, { type: "bearer" })
      .expect(200);
    expect(outOfScope.body.items[0]).toMatchObject({
      id: conflict.id,
      taskId: null,
    });
    const result = await request(app)
      .patch("/api/notifications/read-all")
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(result.body.count).toBe(3);
    const read = await request(app)
      .get("/api/notifications")
      .query({ ...query, page: 2 })
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(read.body.unread).toBe(0);
    expect(read.body.items[0].read).toBe(true);
    expect(
      (await db.notification.findUnique({ where: { id: conflict.id } })).read,
    ).toBe(false);
  });
  it("rejects assignment outside department", async () => {
    const r = await request(app)
      .post("/api/tasks")
      .auth(managerToken, { type: "bearer" })
      .send({
        title: "Invalid scope",
        assigneeId: outsider.id,
        departmentId: other.id,
        dueAt: new Date().toISOString(),
      });
    expect(r.status).toBe(403);
  });
  it("rejects invalid workflow jumps", async () => {
    expect(
      (
        await request(app)
          .patch("/api/tasks/" + task.id + "/status")
          .auth(employeeToken, { type: "bearer" })
          .send({ status: "IN_REVIEW" })
      ).status,
    ).toBe(409);
  });
  it("starts and submits work", async () => {
    for (const status of ["IN_PROGRESS", "IN_REVIEW"])
      expect(
        (
          await request(app)
            .patch("/api/tasks/" + task.id + "/status")
            .auth(employeeToken, { type: "bearer" })
            .send({ status })
        ).status,
      ).toBe(200);
  });
  it("lists only pending approvals", async () => {
    const r = await request(app)
      .get("/api/approvals?status=TODO")
      .auth(managerToken, { type: "bearer" });
    expect(r.status).toBe(200);
    expect(r.body.items.find((x: any) => x.id === task.id)?.status).toBe(
      "IN_REVIEW",
    );
  });
  it("prevents self approval", async () => {
    expect(
      (
        await request(app)
          .patch("/api/tasks/" + task.id + "/status")
          .auth(employeeToken, { type: "bearer" })
          .send({ status: "COMPLETED" })
      ).status,
    ).toBe(403);
  });
  it("allows independent review and computes KPIs", async () => {
    expect(
      (
        await request(app)
          .patch("/api/tasks/" + task.id + "/status")
          .auth(managerToken, { type: "bearer" })
          .send({ status: "COMPLETED", comment: "Verified" })
      ).status,
    ).toBe(200);
    const r = await request(app)
      .get("/api/kpis")
      .auth(employeeToken, { type: "bearer" });
    expect(r.body).toMatchObject({
      total: 1,
      completed: 1,
      completionRate: 100,
      onTimeRate: 100,
      weightedScore: 100,
    });
    expect(await db.approval.count({ where: { taskId: task.id } })).toBe(1);
    const approved = await request(app)
      .get("/api/approvals")
      .query({ status: "COMPLETED", search: task.title })
      .auth(managerToken, { type: "bearer" })
      .expect(200);
    expect(approved.body.items).toContainEqual(
      expect.objectContaining({ id: task.id, status: "COMPLETED" }),
    );
    const detail = await request(app)
      .get("/api/tasks/" + task.id)
      .auth(managerToken, { type: "bearer" })
      .expect(200);
    expect(detail.body.approvals).toContainEqual(
      expect.objectContaining({ decision: "COMPLETED", comment: "Verified" }),
    );
  });
  it("exports scoped data", async () => {
    for (const format of ["csv", "xlsx", "pdf"]) {
      const r = await request(app)
        .get("/api/reports/" + format)
        .auth(employeeToken, { type: "bearer" });
      expect(r.status).toBe(200);
      expect(r.headers["content-disposition"]).toContain(format);
    }
  });
  it("rejects spoofed file contents and authorizes downloads", async () => {
    const bad = await request(app)
      .post("/api/tasks/" + task.id + "/attachments")
      .auth(employeeToken, { type: "bearer" })
      .attach("file", Buffer.from("not a pdf"), {
        filename: "fake.pdf",
        contentType: "application/pdf",
      });
    expect(bad.status).toBe(400);
    const r = await request(app)
      .post("/api/tasks/" + task.id + "/attachments")
      .auth(employeeToken, { type: "bearer" })
      .attach("file", Buffer.from("%PDF-1.4\n%%EOF"), {
        filename: "test.pdf",
        contentType: "application/pdf",
      });
    expect(r.status).toBe(201);
    expect(
      (
        await request(app)
          .get("/api/attachments/" + r.body.id)
          .auth(outsideToken, { type: "bearer" })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get("/api/attachments/" + r.body.id)
          .auth(employeeToken, { type: "bearer" })
      ).status,
    ).toBe(200);
    const file = await db.attachment.findUnique({ where: { id: r.body.id } });
    if (process.env.VERCEL === "1") {
      expect(Buffer.from(file.contents).toString()).toBe("%PDF-1.4\n%%EOF");
    } else {
      await (
        await import("node:fs/promises")
      ).unlink((await import("node:path")).resolve("uploads", file.path));
    }
  });
  it("creates a task with a reference visible to its assignee", async () => {
    const title = "Task with a reference " + suffix;
    const payload = JSON.stringify({
      title,
      assigneeId: employee.id,
      departmentId: department.id,
      dueAt: new Date(Date.now() + 86400000).toISOString(),
    });
    const create = (text: string) =>
      request(app)
        .post("/api/tasks")
        .auth(managerToken, { type: "bearer" })
        .field("task", payload)
        .attach("file", Buffer.from(text), {
          filename: "reference.dat",
          contentType: "application/pdf",
        });

    await create("invalid PDF").expect(400);
    expect(await db.task.count({ where: { title } })).toBe(0);

    const contents = "%PDF-1.4\n%%EOF";
    const assigned = await create(contents).expect(201);
    const endpoint = "/api/tasks/" + assigned.body.id;
    const detail = await request(app)
      .get(endpoint)
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(detail.body.creator).toEqual({ id: manager.id, name: manager.name });
    expect(detail.body.attachments).toHaveLength(1);
    const [file] = detail.body.attachments;
    expect(file).toMatchObject({
      name: "reference.dat",
      mime: "application/pdf",
    });

    const list = await request(app)
      .get("/api/tasks")
      .query({ search: title })
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    expect(list.body.items[0].creator).toEqual(detail.body.creator);

    const fileEndpoint = "/api/attachments/" + file.id;
    await request(app)
      .get(fileEndpoint)
      .auth(outsideToken, { type: "bearer" })
      .expect(404);
    const response = await request(app)
      .get(fileEndpoint)
      .auth(employeeToken, { type: "bearer" })
      .buffer(true)
      .expect("Content-Type", "application/pdf")
      .expect(200);
    expect(response.body.toString()).toBe(contents);
  });
  it("rotates refresh tokens and revokes reused families", async () => {
    const signed = await request(app)
      .post("/api/auth/login")
      .send({ email: employee.email, password });
    const cookie = signed.headers["set-cookie"][0].split(";")[0];
    const first = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", cookie);
    expect(first.status).toBe(200);
    await request(app)
      .get("/api/tasks")
      .auth(signed.body.accessToken, { type: "bearer" })
      .expect(200);
    expect(
      (await request(app).post("/api/auth/refresh").set("Cookie", cookie))
        .status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post("/api/auth/refresh")
          .set("Cookie", first.headers["set-cookie"][0].split(";")[0])
      ).status,
    ).toBe(401);
    await request(app)
      .get("/api/tasks")
      .auth(first.body.accessToken, { type: "bearer" })
      .expect(401);
  });
  it("enforces each inactivity option on the server without allowing refresh or activity to revive it", async () => {
    try {
      for (const minutes of [1, 3, 5, 15]) {
        const signed = await request(app)
          .post("/api/auth/login")
          .send({ email: employee.email, password })
          .expect(200);
        const token = signed.body.accessToken;
        const cookie = signed.headers["set-cookie"][0].split(";")[0];
        const setting = await request(app)
          .patch("/api/auth/session")
          .auth(token, { type: "bearer" })
          .send({ idleTimeoutMinutes: minutes })
          .expect(200);
        expect(setting.body.session.idleTimeoutMinutes).toBe(minutes);
        expect(
          (await db.user.findUnique({ where: { id: employee.id } }))
            .idleTimeoutMinutes,
        ).toBe(minutes);
        const familyId = signed.body.session.id;
        await db.session.updateMany({
          where: { familyId },
          data: {
            lastActivityAt: new Date(Date.now() - minutes * 60000 + 15000),
          },
        });
        await request(app)
          .get("/api/tasks")
          .auth(token, { type: "bearer" })
          .expect(200);
        await db.session.updateMany({
          where: { familyId },
          data: {
            lastActivityAt: new Date(Date.now() - minutes * 60000 - 1000),
          },
        });
        await request(app)
          .post("/api/auth/activity")
          .auth(token, { type: "bearer" })
          .send({})
          .expect(401);
        await request(app)
          .get("/api/tasks")
          .auth(token, { type: "bearer" })
          .expect(401);
        const refresh = await request(app)
          .post("/api/auth/refresh")
          .set("Cookie", cookie)
          .expect(401);
        expect(refresh.headers["set-cookie"][0]).toContain(
          "Expires=Thu, 01 Jan 1970",
        );
      }
    } finally {
      await db.user.update({
        where: { id: employee.id },
        data: { idleTimeoutMinutes: 15 },
      });
    }
  });
  it("rejects invalid timeout settings, retains the saved preference, and ignores polling and refresh as activity", async () => {
    const signed = await request(app)
      .post("/api/auth/login")
      .send({ email: employee.email, password })
      .expect(200);
    const token = signed.body.accessToken;
    const familyId = signed.body.session.id;
    expect(signed.body.session.idleTimeoutMinutes).toBe(15);
    for (const value of [0, 2, 4, 6, "1", null]) {
      await request(app)
        .patch("/api/auth/session")
        .auth(token, { type: "bearer" })
        .send({ idleTimeoutMinutes: value })
        .expect(400);
    }
    const old = new Date(Date.now() - 30000);
    await db.session.updateMany({
      where: { familyId },
      data: { lastActivityAt: old },
    });
    await request(app)
      .get("/api/notifications")
      .auth(token, { type: "bearer" })
      .expect(200);
    await request(app)
      .get("/api/auth/me")
      .auth(token, { type: "bearer" })
      .expect(200);
    const rotated = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", signed.headers["set-cookie"][0].split(";")[0])
      .expect(200);
    const current = await db.session.findFirst({
      where: { familyId, revokedAt: null },
    });
    expect(current.lastActivityAt.getTime()).toBe(old.getTime());
    expect(rotated.body.session.absoluteExpiresAt).toBe(
      signed.body.session.absoluteExpiresAt,
    );
    await request(app)
      .post("/api/auth/activity")
      .auth(rotated.body.accessToken, { type: "bearer" })
      .send({ activityAgeMs: -1 })
      .expect(400);
    await request(app)
      .post("/api/auth/activity")
      .auth(rotated.body.accessToken, { type: "bearer" })
      .send({})
      .expect(200);
    expect(
      (
        await db.session.findFirst({ where: { familyId, revokedAt: null } })
      ).lastActivityAt.getTime(),
    ).toBeGreaterThan(old.getTime());
    await db.session.updateMany({
      where: { familyId, revokedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await request(app)
      .post("/api/auth/activity")
      .auth(rotated.body.accessToken, { type: "bearer" })
      .send({})
      .expect(401);
  });
  it("revokes access tokens immediately on logout without ending independent sessions", async () => {
    const signed = await request(app)
      .post("/api/auth/login")
      .send({ email: employee.email, password })
      .expect(200);
    const rotated = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", signed.headers["set-cookie"][0].split(";")[0])
      .expect(200);
    await request(app)
      .post("/api/auth/logout")
      .auth(signed.body.accessToken, { type: "bearer" })
      .expect(200);
    for (const token of [signed.body.accessToken, rotated.body.accessToken])
      await request(app)
        .get("/api/tasks")
        .auth(token, { type: "bearer" })
        .expect(401);
    await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", rotated.headers["set-cookie"][0].split(";")[0])
      .expect(401);
    await request(app)
      .get("/api/tasks")
      .auth(employeeToken, { type: "bearer" })
      .expect(200);
    await request(app).post("/api/auth/refresh").expect(401);
  });
  it("requires session-bound JWT claims and rejects the wrong algorithm, purpose, audience, and lifetime", async () => {
    const payload = jwt.decode(employeeToken) as jwt.JwtPayload;
    expect(payload.exp! - payload.iat!).toBe(300);
    expect(payload.sid).toBeTruthy();
    expect(payload.jti).toBeTruthy();
    const secret = process.env.JWT_SECRET!;
    const missingSid = { ...payload };
    delete missingSid.sid;
    const missingExp = { ...payload };
    delete missingExp.exp;
    const missingVersion = { ...payload };
    delete missingVersion.version;
    for (const claims of [
      missingSid,
      missingExp,
      missingVersion,
      { ...payload, tokenUse: "refresh" },
      { ...payload, aud: "another-app" },
      { ...payload, exp: payload.iat! + 900 },
      { ...payload, sid: randomUUID() },
    ]) {
      await request(app)
        .get("/api/tasks")
        .auth(jwt.sign(claims, secret, { algorithm: "HS256" }), {
          type: "bearer",
        })
        .expect(401);
    }
    await request(app)
      .get("/api/tasks")
      .auth(jwt.sign(payload, secret, { algorithm: "HS384" }), {
        type: "bearer",
      })
      .expect(401);
  });
  it("cannot revive a session when logout races with refresh rotation", async () => {
    const signed = await request(app)
      .post("/api/auth/login")
      .send({ email: employee.email, password })
      .expect(200);
    const [refresh, logout] = await Promise.all([
      request(app)
        .post("/api/auth/refresh")
        .set("Cookie", signed.headers["set-cookie"][0].split(";")[0]),
      request(app)
        .post("/api/auth/logout")
        .auth(signed.body.accessToken, { type: "bearer" }),
    ]);
    expect(logout.status).toBe(200);
    expect([200, 401]).toContain(refresh.status);
    await request(app)
      .get("/api/auth/me")
      .auth(signed.body.accessToken, { type: "bearer" })
      .expect(401);
    if (refresh.status === 200) {
      await request(app)
        .get("/api/auth/me")
        .auth(refresh.body.accessToken, { type: "bearer" })
        .expect(401);
      await request(app)
        .post("/api/auth/refresh")
        .set("Cookie", refresh.headers["set-cookie"][0].split(";")[0])
        .expect(401);
    }
    expect(
      (
        await db.sessionFamily.findUnique({
          where: { id: signed.body.session.id },
        })
      ).revokedAt,
    ).not.toBeNull();
  });
  it("blocks deactivated users immediately", async () => {
    await request(app)
      .patch("/api/users/" + outsider.id)
      .auth(adminToken, { type: "bearer" })
      .send({ active: false })
      .expect(200);
    await request(app)
      .get("/api/tasks")
      .auth(outsideToken, { type: "bearer" })
      .expect(401);
  });
  it("runs idempotent overdue, reminder and recurring jobs", async () => {
    const recurring = await db.task.create({
      data: {
        title: "Recurring " + suffix,
        creatorId: admin.id,
        assigneeId: employee.id,
        departmentId: department.id,
        status: "COMPLETED",
        completedAt: new Date(),
        startAt: new Date(Date.now() - 3600000),
        dueAt: new Date(),
        recurrenceDays: 7,
      },
    });
    const overdue = await db.task.create({
      data: {
        title: "Overdue " + suffix,
        creatorId: admin.id,
        assigneeId: employee.id,
        departmentId: department.id,
        dueAt: new Date(Date.now() - 86400000),
      },
    });
    const reminder = await db.task.create({
      data: {
        title: "Reminder " + suffix,
        creatorId: admin.id,
        assigneeId: employee.id,
        departmentId: department.id,
        dueAt: new Date(Date.now() + 3600000),
      },
    });
    const { processMaintenance } = await import("../src/jobs/maintenance.js");
    await processMaintenance();
    await processMaintenance();
    expect(await db.task.count({ where: { parentId: recurring.id } })).toBe(1);
    const next = await db.task.findUnique({
      where: { parentId: recurring.id },
    });
    expect(next.dueAt.getTime() - next.startAt.getTime()).toBe(
      recurring.dueAt.getTime() - recurring.startAt.getTime(),
    );
    expect(
      await db.notification.count({
        where: { message: "Overdue: " + overdue.title },
      }),
    ).toBe(1);
    expect(
      await db.notification.count({
        where: { message: "Due soon: " + reminder.title },
      }),
    ).toBe(1);
  });
  it("authenticates sockets and delivers private real-time assignments", async () => {
    const { login } = await import("../src/services/auth.js");
    const { accessToken: socketToken } = await login(employee.email, password);
    const { createServer } = await import("node:http");
    const { io: connect } = await import("socket.io-client");
    const sockets = await import("../src/sockets/index.js");
    const server = createServer(app);
    sockets.setupSockets(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address() as { port: number };
    const url = "http://127.0.0.1:" + address.port;
    const denied = connect(url, {
      auth: { token: "invalid" },
      reconnection: false,
    });
    const socket = connect(url, {
      auth: { token: socketToken },
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        denied.once("connect_error", () => resolve());
        denied.once("connect", () => reject(Error("Invalid socket accepted")));
      });
      await new Promise<void>((resolve, reject) => {
        if (socket.connected) return resolve();
        socket.once("connect", () => resolve());
        socket.once("connect_error", reject);
      });
      const notification = new Promise<any>((resolve) =>
        socket.once("notification", resolve),
      );
      const r = await request(app)
        .post("/api/tasks")
        .auth(adminToken, { type: "bearer" })
        .send({
          title: "Socket " + suffix,
          assigneeId: employee.id,
          departmentId: department.id,
          dueAt: new Date(Date.now() + 172800000).toISOString(),
        });
      expect(r.status).toBe(201);
      expect((await notification).userId).toBe(employee.id);
      const disconnected = new Promise<void>((resolve) =>
        socket.once("disconnect", () => resolve()),
      );
      await request(app)
        .post("/api/auth/logout")
        .auth(socketToken, { type: "bearer" })
        .expect(200);
      await disconnected;
      expect(socket.connected).toBe(false);
    } finally {
      denied.disconnect();
      socket.disconnect();
      await new Promise<void>((resolve) => sockets.io!.close(() => resolve()));
    }
  }, 10000);
  it("alerts Telegram for sign-in, sign-out, assignments, and tracked task statuses", async () => {
    const delivery = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => new Response());
    vi.stubGlobal("fetch", delivery);
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:test-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "12345");
    try {
      await request(app)
        .post("/api/auth/login")
        .send({ email: admin.email, password: "wrong-password" })
        .expect(401);
      const signedIn = await request(app)
        .post("/api/auth/login")
        .send({ email: admin.email, password })
        .expect(200);
      const renewed = await request(app)
        .post("/api/auth/refresh")
        .set("Cookie", signedIn.headers["set-cookie"][0].split(";")[0])
        .expect(200);
      const cookie = renewed.headers["set-cookie"][0].split(";")[0];
      for (let attempt = 0; attempt < 2; attempt++) {
        await request(app)
          .post("/api/auth/logout")
          .set("Cookie", cookie)
          .expect(200);
      }

      const title = "Telegram assignment " + suffix;
      const created = await request(app)
        .post("/api/tasks")
        .auth(managerToken, { type: "bearer" })
        .send({
          title,
          assigneeId: employee.id,
          departmentId: department.id,
          dueAt: new Date().toISOString(),
          recurrenceDays: 7,
        })
        .expect(201);
      const endpoint = "/api/tasks/" + created.body.id + "/status";
      for (const status of ["IN_PROGRESS", "IN_REVIEW"]) {
        await request(app)
          .patch(endpoint)
          .auth(employeeToken, { type: "bearer" })
          .send({ status })
          .expect(200);
      }
      await request(app)
        .patch(endpoint)
        .auth(managerToken, { type: "bearer" })
        .send({ status: "REJECTED", comment: "Please update the totals" })
        .expect(200);
      for (const status of ["IN_PROGRESS", "IN_REVIEW"]) {
        await request(app)
          .patch(endpoint)
          .auth(employeeToken, { type: "bearer" })
          .send({ status })
          .expect(200);
      }
      const completed = await request(app)
        .patch(endpoint)
        .auth(managerToken, { type: "bearer" })
        .send({ status: "COMPLETED" })
        .expect(200);
      expect(completed.body.completedAt).toEqual(expect.any(String));
      const overdueTitle = "Telegram overdue " + suffix;
      const dueSoonTitle = "Telegram due soon " + suffix;
      await db.task.createMany({
        data: [
          { title: overdueTitle, dueAt: new Date(Date.now() - 3600000) },
          { title: dueSoonTitle, dueAt: new Date(Date.now() + 3600000) },
        ].map((task) => ({
          ...task,
          creatorId: manager.id,
          assigneeId: employee.id,
          departmentId: department.id,
        })),
      });
      const { processMaintenance } = await import("../src/jobs/maintenance.js");
      await processMaintenance();
      await processMaintenance();

      const messages = delivery.mock.calls.map(
        ([, init]) => JSON.parse(String(init?.body)).text,
      );
      expect(messages).toEqual([
        expect.stringContaining("🔓 Task Status: Logged in"),
        expect.stringContaining("🔒 Task Status: Logged out"),
        expect.stringContaining(
          `🆕 Alert: New\nTask: ${title}\nAssigned by: ${manager.name}`,
        ),
        expect.stringContaining("🚧 Task Status: In progress"),
        expect.stringContaining("🔍 Task Status: In review"),
        expect.stringContaining("📝 Task Status: Changes requested"),
        expect.stringContaining("🚧 Task Status: In progress"),
        expect.stringContaining("🔍 Task Status: In review"),
        expect.stringContaining("✅ Task Status: Completed"),
        expect.stringMatching(
          new RegExp(
            `⚠️ Task Status: Overdue[\\s\\S]*Task: ${overdueTitle}[\\s\\S]*\\nDue: `,
          ),
        ),
        expect.stringMatching(
          new RegExp(
            `⏰ Task Status: Due soon[\\s\\S]*Task: ${dueSoonTitle}[\\s\\S]*\\nDue: `,
          ),
        ),
        expect.stringContaining(
          `🔁 Alert: Repeat\nTask: ${title}\nAssigned by: ${manager.name}`,
        ),
      ]);
    } finally {
      vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
      vi.unstubAllGlobals();
    }
  }, 15000);
});
