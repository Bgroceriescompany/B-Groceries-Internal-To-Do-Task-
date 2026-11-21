import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { auth, roles } from "../middleware/auth.js";
import { loginInput } from "../validators/index.js";
import { login, logout, rotate } from "../services/auth.js";
import { db, env, origins } from "../config/index.js";
import { ensure } from "../utils/errors.js";
import * as c from "../controllers/api.js";
import { exportReport, previewReport } from "../modules/reports/controller.js";
import {
  upload,
  saveUpload,
  downloadUpload,
} from "../modules/tasks/uploads.js";
import { access, available, modules } from "../modules/roles/access.js";
import { io } from "../sockets/index.js";
export const router = Router();
const cookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/api/auth",
  maxAge: 7 * 86400000,
};
router.use((req, res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    ensure(
      !req.headers.origin || origins.includes(req.headers.origin),
      403,
      "Origin is not allowed",
    );
  }
  next();
});
router.post(
  "/auth/login",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
  async (req, res) => {
    const data = loginInput.parse(req.body);
    const result = await login(data.email, data.password);
    res
      .cookie("refresh", result.refresh, cookieOptions)
      .json({ user: result.user, accessToken: result.accessToken });
  },
);
router.post("/auth/refresh", async (req, res) => {
  const result = await rotate(z.string().min(1).parse(req.cookies.refresh));
  res
    .cookie("refresh", result.refresh, cookieOptions)
    .json({ user: result.user, accessToken: result.accessToken });
});
router.post("/auth/logout", async (req, res) => {
  if (typeof req.cookies.refresh === "string" && req.cookies.refresh) {
    await logout(req.cookies.refresh);
  }
  res.clearCookie("refresh", cookieOptions).json({ ok: true });
});
router.use(auth);
router.get("/auth/me", async (req, res) => {
  res.json(req.user);
});
router.post("/auth/password", async (req, res) => {
  const data = z
    .object({
      currentPassword: z.string(),
      newPassword: z.string().min(12).max(128),
    })
    .parse(req.body);
  const argon2 = (await import("argon2")).default;
  const u = await db.user.findUniqueOrThrow({ where: { id: req.user.id } });
  ensure(
    await argon2.verify(u.passwordHash, data.currentPassword),
    400,
    "Current password is incorrect",
  );
  ensure(
    data.currentPassword !== data.newPassword,
    400,
    "Choose a different password",
  );
  if (u.mustChangePassword)
    ensure(
      data.newPassword === req.body.confirmPassword,
      400,
      "Passwords must match",
    );
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: u.id, credentialVersion: u.credentialVersion },
      data: {
        mustChangePassword: false,
        credentialVersion: { increment: 1 },
        passwordHash: await argon2.hash(data.newPassword, {
          type: argon2.argon2id,
        }),
      },
    });
    await tx.session.updateMany({
      where: { userId: u.id },
      data: { revokedAt: new Date() },
    });
    await tx.audit.create({
      data: { actorId: u.id, action: "PASSWORD_CHANGED", entityId: u.id },
    });
  });
  res.clearCookie("refresh", cookieOptions).json({ ok: true });
});
router.use(async (req, res, next) => {
  const route = req.path.toLowerCase().replace(/\/+$/, "");
  const key = route.split("/")[1];
  const granted = await access(req.user.role);
  res.locals.modules = granted;
  const aliases: Record<string, string> = {
    dashboards: "overview",
    users: "employees",
    attachments: "tasks",
    assignment: "tasks",
    roles: "employees",
  };
  let needed = [aliases[key] ?? key];
  if (
    key === "tasks" &&
    route.endsWith("/status") &&
    ["COMPLETED", "REJECTED"].includes(req.body?.status)
  )
    needed = ["approvals"];
  if (
    (key === "tasks" && req.method === "GET" && route !== "/tasks") ||
    key === "attachments"
  )
    needed = ["tasks", "approvals"];
  ensure(
    granted.some((m) => needed.includes(m)),
    403,
    "Module access denied",
  );
  next();
});
router.get(
  "/assignment",
  roles("ADMIN", "DIRECTOR", "MANAGER"),
  async (req, res) => {
    const where =
      req.user.role === "MANAGER"
        ? {
            id: req.user.departmentId ?? "00000000-0000-0000-0000-000000000000",
          }
        : {};
    res.json(
      await db.department.findMany({
        where,
        select: {
          id: true,
          name: true,
          users: { where: { active: true }, select: { id: true, name: true } },
        },
        orderBy: { name: "asc" },
      }),
    );
  },
);
router.get("/tasks", c.listTasks);
router.post("/tasks", roles("ADMIN", "DIRECTOR", "MANAGER"), upload, c.addTask);
router.get("/tasks/:id", c.getTask);
router.patch("/tasks/:id/status", c.changeTask);
router.post("/tasks/:id/attachments", upload, saveUpload);
router.get("/attachments/:id", downloadUpload);
router.get("/departments", c.departments);
router.post("/departments", roles("ADMIN", "DIRECTOR"), c.addDepartment);
router.get("/users", c.users);
router.get("/employees", c.users);
router.post("/users", roles("ADMIN"), c.addUser);
router.patch("/users/:id", roles("ADMIN"), c.updateUser);
router.get("/roles", roles("ADMIN"), async (req, res) =>
  res.json(
    await Promise.all(
      (["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"] as const).map(
        async (role) => ({
          role,
          available: available(role),
          modules: await access(role),
        }),
      ),
    ),
  ),
);
router.put("/roles/:role", roles("ADMIN"), async (req, res) => {
  const role = z
    .enum(["DIRECTOR", "MANAGER", "EMPLOYEE"])
    .parse(req.params.role);
  const selected = z
    .array(z.enum(modules))
    .refine(
      (v) =>
        new Set(v).size === v.length &&
        v.every((m) => available(role).includes(m)),
    )
    .parse(req.body.modules);
  await db.$transaction([
    db.rolePolicy.upsert({
      where: { role },
      create: { role, modules: selected },
      update: { modules: selected },
    }),
    db.audit.create({
      data: {
        actorId: req.user.id,
        action: "ROLE_MODULES_UPDATED",
        entityId: role,
      },
    }),
  ]);
  const users = await db.user.findMany({
    where: { role },
    select: { id: true },
  });
  for (const user of users) io?.in(user.id).disconnectSockets(true);
  res.json({ role, modules: selected });
});
router.get("/dashboards", c.dashboard);
router.get("/kpis", c.dashboard);
router.get(
  "/approvals",
  (req, res, next) => {
    res.locals.approvals = true;
    next();
  },
  c.listTasks,
);
router.get("/notifications", c.notifications);
router.patch("/notifications/read-all", c.readAllNotifications);
router.patch("/notifications/:id/read", c.readNotification);
router.get("/audit", roles("ADMIN", "DIRECTOR"), c.audit);
router.get("/reports/preview", previewReport);
router.get("/reports/:format", exportReport);
