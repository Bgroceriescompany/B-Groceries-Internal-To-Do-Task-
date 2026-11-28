import { randomBytes } from "node:crypto";
import { io } from "../../sockets/index.js";
import type { RequestHandler } from "express";
import { z } from "zod";
import argon2 from "argon2";
import type { Prisma } from "@prisma/client";
import { db } from "../../config/index.js";
import { pageInput, positionInput, userInput } from "../../validators/index.js";
import {
  taskScope,
  taskInclude,
  taskRepository,
} from "../../repositories/tasks.js";
import { createTask, transition } from "../../services/tasks.js";
import { calculateKpis } from "../../services/kpis.js";
import { ensure } from "../../utils/errors.js";
const id = (value: unknown) => z.string().uuid().parse(value);
async function temporaryCredential() {
  const password = randomBytes(18).toString("base64url");
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  return { password, passwordHash };
}
async function revokeUserSessions(
  tx: Prisma.TransactionClient,
  userId: string,
) {
  const where = { userId, revokedAt: null };
  const data = { revokedAt: new Date() };
  await tx.session.updateMany({ where, data });
  await tx.sessionFamily.updateMany({ where, data });
}
export const users: RequestHandler = async (req, res) => {
  const q = pageInput.parse(req.query);
  const where = {
    AND: q.departmentId ? [{ departmentId: q.departmentId }] : [],
    ...(req.user.role === "MANAGER"
      ? {
          departmentId:
            req.user.departmentId ?? "00000000-0000-0000-0000-000000000000",
        }
      : {}),
    ...(req.user.role === "EMPLOYEE" ? { id: req.user.id } : {}),
    name: { contains: q.search, mode: "insensitive" as const },
  };
  const [items, total] = await db.$transaction([
    db.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        position: true,
        role: true,
        departmentId: true,
        department: true,
        active: true,
      },
      take: q.limit,
      skip: (q.page - 1) * q.limit,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    db.user.count({ where }),
  ]);
  res.json({ items, total, page: q.page, limit: q.limit });
};
export const addUser: RequestHandler = async (req, res) => {
  const data = userInput.parse(req.body);
  const { password, passwordHash } = await temporaryCredential();
  const user = await db.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        ...data,
        email: data.email.toLowerCase(),
        passwordHash,
        mustChangePassword: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        position: true,
        role: true,
        departmentId: true,
      },
    });
    await tx.audit.create({
      data: { actorId: req.user.id, action: "USER_CREATED", entityId: user.id },
    });
    return user;
  });
  res
    .set("Cache-Control", "no-store")
    .status(201)
    .json({ ...user, temporaryPassword: password });
};
export const updateUser: RequestHandler = async (req, res) => {
  const userId = id(req.params.id);
  const data = z
    .object({
      name: userInput.shape.name.optional(),
      email: userInput.shape.email.toLowerCase().optional(),
      position: positionInput.optional(),
      active: z.boolean().optional(),
      role: z.enum(["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"]).optional(),
      departmentId: z.string().uuid().nullable().optional(),
    })
    .refine((v) => Object.keys(v).length > 0)
    .parse(req.body);
  ensure(
    userId !== req.user.id || Object.keys(data).every((k) => k === "position"),
    400,
    "Use another administrator to change your own access",
  );
  if (req.user.role !== "ADMIN") {
    ensure(
      Object.keys(req.body).every((k) => k === "position"),
      403,
      "Only administrators may change account access",
    );
    if (req.user.role === "EMPLOYEE")
      ensure(userId === req.user.id, 403, "Permission denied");
  }
  const accessChanged = ["active", "email", "role", "departmentId"].some(
    (key) => key in data,
  );
  res.json(
    await db.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: {
          id: userId,
          ...(req.user.role === "MANAGER"
            ? {
                departmentId:
                  req.user.departmentId ??
                  "00000000-0000-0000-0000-000000000000",
              }
            : {}),
        },
        data: {
          ...data,
          ...(accessChanged ? { credentialVersion: { increment: 1 } } : {}),
        },
        select: {
          id: true,
          name: true,
          email: true,
          position: true,
          role: true,
          active: true,
          departmentId: true,
        },
      });
      if (accessChanged) await revokeUserSessions(tx, userId);
      await tx.audit.create({
        data: {
          actorId: req.user.id,
          action: accessChanged
            ? "USER_ACCESS_UPDATED"
            : data.name !== undefined
              ? "USER_PROFILE_UPDATED"
              : "POSITION_UPDATED",
          entityId: userId,
        },
      });
      return u;
    }),
  );
  if (accessChanged) io?.in(userId).disconnectSockets(true);
};
export const resetUserPassword: RequestHandler = async (req, res) => {
  const userId = id(req.params.id);
  ensure(
    userId !== req.user.id,
    400,
    "Use account settings to change your own password",
  );
  const { password, passwordHash } = await temporaryCredential();
  const user = await db.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        mustChangePassword: true,
        credentialVersion: { increment: 1 },
      },
      select: { email: true },
    });
    await revokeUserSessions(tx, userId);
    await tx.audit.create({
      data: {
        actorId: req.user.id,
        action: "USER_PASSWORD_RESET",
        entityId: userId,
      },
    });
    return updated;
  });
  io?.in(userId).disconnectSockets(true);
  res
    .set("Cache-Control", "no-store")
    .json({ email: user.email, temporaryPassword: password });
};
