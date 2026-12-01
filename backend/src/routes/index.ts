import { timeAuth } from "../config/performance.js";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { auth, roles } from "../middleware/auth.js";
import { loginInput } from "../validators/index.js";
import { login, hashToken, rotate } from "../services/auth.js";
import { database, db, env, isAllowedOrigin } from "../config/index.js";
import { ensure } from "../utils/errors.js";
import * as c from "../controllers/api.js";
import { exportReport, previewReport, reportAssignees } from "../modules/reports/controller.js";
import {
  upload,
  saveUpload,
  downloadUpload,
} from "../modules/tasks/uploads.js";
import {
  permissions,
  allPermissions,
  available,
  editable,
  modules,
} from "../modules/roles/access.js";
import { io } from "../sockets/index.js";
import {
  sessionInfo,
  sessionLifetimeMs,
  verifyAccessClaims,
  requireLiveSession,
  revokeSessionFamily,
} from "../services/sessions.js";
import { publicUser } from "../services/auth.js";
import { sendTelegramAlert } from "../services/telegram.js";
export const router = Router();
const cookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/api/auth",
  maxAge: sessionLifetimeMs,
};
router.use((req, res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    ensure(
      isAllowedOrigin(req.headers.origin, req.headers.host),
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
    const result = await timeAuth(() => login(data.email, data.password));
    res.cookie("refresh", result.refresh, cookieOptions).json({
      user: result.user,
      accessToken: result.accessToken,
      session: result.session,
    });
  },
);
router.post("/auth/refresh", async (req, res) => {
  if (!/^[a-f0-9]{96}$/.test(req.cookies.refresh ?? "")) {
    res.clearCookie("refresh", cookieOptions);
    return res.status(401).json({ message: "Please sign in again" });
  }
  let result;
  try {
    result = await timeAuth(() => rotate(req.cookies.refresh));
  } catch (err) {
    res.clearCookie("refresh", cookieOptions);
    throw err;
  }
  res
    .cookie("refresh", result.refresh, {
      ...cookieOptions,
      maxAge: Math.max(
        0,
        new Date(result.session.absoluteExpiresAt).getTime() - Date.now(),
      ),
    })
    .json({
      user: result.user,
      accessToken: result.accessToken,
      session: result.session,
    });
});
router.post("/auth/logout", async (req, res) => {
  const families = new Set<string>();
  if (/^[a-f0-9]{96}$/.test(req.cookies.refresh ?? "")) {
    const session = await db.session.findUnique({
      where: { tokenHash: hashToken(req.cookies.refresh) },
    });
    if (session) families.add(session.familyId);
  }
  try {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    if (token) families.add(verifyAccessClaims(token).sid);
  } catch {
    /* An invalid access token must not prevent cookie-session logout. */
  }
  for (const familyId of families) {
    const active = await db.session.findFirst({
      where: {
        familyId,
        revokedAt: null,
        family: { revokedAt: null },
        expiresAt: { gt: new Date() },
      },
      select: { user: { select: { name: true } } },
    });
    await revokeSessionFamily(familyId);
    io?.in(`session:${familyId}`).disconnectSockets(true);
    if (active)
      await sendTelegramAlert({
        name: active.user.name,
        status: "Logged out",
        time: new Date(),
        kind: "New",
      });
  }
  res.clearCookie("refresh", cookieOptions).json({ ok: true });
});
router.use(auth);
router.get("/health/database", roles("ADMIN"), async (_req, res) => {
  try {
    const status = await database.health();
    res
      .status(
        status.primary && ["ready", "disabled"].includes(status.replica)
          ? 200
          : 503,
      )
      .json(status);
  } catch {
    res.status(503).json({ primary: false, replica: "unknown" });
  }
});
router.get("/auth/session", (req, res) =>
  res.json({ session: sessionInfo(req.authSession, req.authSession.user) }),
);
router.post("/auth/activity", async (req, res) => {
  const { activityAgeMs } = z
    .object({ activityAgeMs: z.number().int().min(0).max(15000).default(0) })
    .strict()
    .parse(req.body ?? {});
  // Ordinary API traffic, refreshes, and socket pings never renew idle time.
  let current = req.authSession;
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = new Date();
    const activityAt = new Date(
      Math.max(current.lastActivityAt.getTime(), now.getTime() - activityAgeMs),
    );
    const updated = await db.session.updateMany({
      where: {
        id: current.id,
        revokedAt: null,
        expiresAt: { gt: now },
        lastActivityAt: {
          gt: new Date(now.getTime() - current.user.idleTimeoutMinutes * 60000),
          lte: activityAt,
        },
      },
      data: { lastActivityAt: activityAt },
    });
    if (updated.count === 1) {
      const latest = await requireLiveSession(
        current.familyId,
        req.user.id,
        current.user.credentialVersion,
      );
      return res.json({ session: sessionInfo(latest, latest.user) });
    }
    current = await requireLiveSession(
      current.familyId,
      req.user.id,
      current.user.credentialVersion,
    );
  }
  res.status(401).json({ message: "Please sign in again" });
});
router.patch("/auth/session", async (req, res) => {
  const { idleTimeoutMinutes } = z
    .object({
      idleTimeoutMinutes: z.union([z.literal(1), z.literal(3), z.literal(5), z.literal(15)]),
    })
    .strict()
    .parse(req.body);
  const user = await db.user.update({
    where: { id: req.user.id },
    data: { idleTimeoutMinutes },
  });
  const current = await requireLiveSession(
    req.authSession.familyId,
    user.id,
    user.credentialVersion,
  );
  res.json({
    user: await publicUser(user),
    session: sessionInfo(current, user),
  });
});
router.get("/auth/me", async (req, res) => {
  res.json(await publicUser(req.authSession.user, req.authSession.grants));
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
  if (u.mustChangePassword || req.body.confirmPassword !== undefined)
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
    await tx.sessionFamily.updateMany({
      where: { userId: u.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.audit.create({
      data: { actorId: u.id, action: "PASSWORD_CHANGED", entityId: u.id },
    });
  });
  io?.in(u.id).disconnectSockets(true);
  res.clearCookie("refresh", cookieOptions).json({ ok: true });
});
router.use(async (req, res, next) => {
  const route = req.path.toLowerCase().replace(/\/+$/, "");
  const key = route.split("/")[1];
  const grants = req.authSession.grants;
  res.locals.modules = grants.modules;
  const read = ["GET", "HEAD", "OPTIONS"].includes(req.method);
  const granted = read ? grants.modules : grants.modifyModules;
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
    (key === "tasks" &&
      req.method === "GET" &&
      !["/tasks", "/tasks/board"].includes(route)) ||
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
router.get("/tasks/board", c.taskBoard);
router.get("/tasks/:id", c.getTask);
router.patch("/tasks/:id/status", c.changeTask);
router.post("/tasks/:id/attachments", upload, saveUpload);
router.get("/attachments/:id", downloadUpload);
router.get("/departments", c.departments);
router.post("/departments", roles("ADMIN", "DIRECTOR"), c.addDepartment);
router.patch("/departments/:id", c.renameDepartment);
router.get("/users", c.users);
router.get("/employees", c.users);
router.post("/users", roles("ADMIN"), c.addUser);
router.patch("/users/:id", c.updateUser);
router.post("/users/:id/reset-password", roles("ADMIN"), c.resetUserPassword);
router.get("/roles", roles("ADMIN"), async (_req, res) =>
  res.json(await allPermissions()),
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
  const allowedEdits = editable(role);
  // Older clients submit visible modules only. Preserve existing write grants.
  const modifyModules =
    req.body.modifyModules === undefined
      ? (await permissions(role)).modifyModules.filter((m) =>
          selected.includes(m),
        )
      : z
          .array(z.enum(modules))
          .refine(
            (v) =>
              new Set(v).size === v.length &&
              v.every((m) => selected.includes(m) && allowedEdits.includes(m)),
          )
          .parse(req.body.modifyModules);
  await db.$transaction([
    db.rolePolicy.upsert({
      where: { role },
      create: { role, modules: selected, modifyModules },
      update: { modules: selected, modifyModules },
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
  res.json({ role, modules: selected, modifyModules });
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
router.get("/notifications/unread", async (req, res) => {
  res.json({
    unread: await db.notification.count({
      where: { userId: req.user.id, read: false },
    }),
  });
});
router.patch("/notifications/read-all", c.readAllNotifications);
router.patch("/notifications/:id/read", c.readNotification);
router.get("/audit", roles("ADMIN", "DIRECTOR"), c.audit);
router.get("/reports/assignees", reportAssignees);
router.get("/reports/preview", previewReport);
router.get("/reports/:format", exportReport);
