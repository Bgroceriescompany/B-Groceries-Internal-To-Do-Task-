import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import argon2 from "argon2";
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
    if (!db) return;
    await db.audit.deleteMany({ where: { actorId: { in: ids } } });
    await db.task.deleteMany({ where: { creatorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.department.deleteMany({
      where: { id: { in: [department?.id, other?.id].filter(Boolean) } },
    });
    await db.$disconnect();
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
          data: { modules: prev.modules },
        });
      else await db.rolePolicy.deleteMany({ where: { role: "MANAGER" } });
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
    const r = await request(app)
      .post("/api/tasks")
      .auth(adminToken, { type: "bearer" })
      .send({
        title: "Integration task " + suffix,
        assigneeId: employee.id,
        departmentId: department.id,
        dueAt: new Date(Date.now() + 86400000).toISOString(),
        weight: 3,
      });
    expect(r.status).toBe(201);
    task = r.body;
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
  it("rotates refresh tokens and revokes reused families", async () => {
    const signed = await request(app)
      .post("/api/auth/login")
      .send({ email: employee.email, password });
    const cookie = signed.headers["set-cookie"][0].split(";")[0];
    const first = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", cookie);
    expect(first.status).toBe(200);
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
      auth: { token: employeeToken },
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
          dueAt: new Date().toISOString(),
        });
      expect(r.status).toBe(201);
      expect((await notification).userId).toBe(employee.id);
    } finally {
      denied.disconnect();
      socket.disconnect();
      await new Promise<void>((resolve) => sockets.io!.close(() => resolve()));
    }
  }, 10000);
});
