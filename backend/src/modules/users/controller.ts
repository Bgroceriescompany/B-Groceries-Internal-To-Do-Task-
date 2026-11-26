import { randomBytes } from "node:crypto";
import { io } from "../../sockets/index.js";
import type { RequestHandler } from "express";
import { z } from "zod";
import argon2 from "argon2";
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
export const users: RequestHandler = async (req, res) => {
  const q = pageInput.parse(req.query);
  const where = {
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
      orderBy: { name: "asc" },
    }),
    db.user.count({ where }),
  ]);
  res.json({ items, total, page: q.page, limit: q.limit });
};
export const addUser: RequestHandler = async (req, res) => {
  const data = userInput.parse(req.body);
  const rest = data;
  const password = randomBytes(18).toString("base64url");
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const user = await db.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        ...rest,
        email: rest.email.toLowerCase(),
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
        data,
        select: {
          id: true,
          name: true,
          position: true,
          role: true,
          active: true,
          departmentId: true,
        },
      });
      if (Object.keys(data).some((k) => k !== "position")) {
        await tx.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.sessionFamily.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await tx.audit.create({
        data: {
          actorId: req.user.id,
          action: Object.keys(data).every((k) => k === "position")
            ? "POSITION_UPDATED"
            : "USER_ACCESS_UPDATED",
          entityId: userId,
        },
      });
      return u;
    }),
  );
  if (Object.keys(data).some((k) => k !== "position"))
    io?.in(userId).disconnectSockets(true);
};
