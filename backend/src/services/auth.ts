import { randomBytes, randomUUID, createHash } from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import type { User } from "@prisma/client";
import { db, env } from "../config/index.js";
import { ensure } from "../utils/errors.js";
import { sendTelegramAlert } from "./telegram.js";
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
import { access } from "../modules/roles/access.js";
export const publicUser = async (u: User) => ({
  id: u.id,
  modules: await access(u.role),
  mustChangePassword: u.mustChangePassword,
  email: u.email,
  name: u.name,
  role: u.role,
  departmentId: u.departmentId,
});
export const accessToken = (u: User) =>
  jwt.sign({ role: u.role, version: u.credentialVersion }, env.JWT_SECRET, {
    subject: u.id,
    expiresIn: "15m",
    issuer: "bgroceries",
    audience: "bgroceries-web",
    algorithm: "HS256",
  });
export async function login(email: string, password: string) {
  const u = await db.user.findUnique({ where: { email: email.toLowerCase() } });
  ensure(
    u?.active && (await argon2.verify(u.passwordHash, password)),
    401,
    "Invalid email or password",
  );
  const refresh = randomBytes(48).toString("hex");
  const time = new Date();
  await db.session.create({
    data: {
      tokenHash: hashToken(refresh),
      familyId: randomUUID(),
      userId: u.id,
      expiresAt: new Date(time.getTime() + 7 * 86400000),
    },
  });
  const user = await publicUser(u);
  await sendTelegramAlert({
    name: u.name,
    status: "Logged in",
    time,
    kind: "New",
  });
  return { user, accessToken: accessToken(u), refresh };
}
export async function logout(token: string) {
  const time = new Date();
  const [session] = await db.session.updateManyAndReturn({
    where: { tokenHash: hashToken(token), revokedAt: null },
    data: { revokedAt: time },
    select: { expiresAt: true, user: { select: { name: true } } },
  });
  if (session && session.expiresAt > time) {
    await sendTelegramAlert({
      name: session.user.name,
      status: "Logged out",
      time,
      kind: "New",
    });
  }
}
export async function rotate(token: string) {
  const old = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  ensure(old, 401, "Invalid session");
  if (old.revokedAt) {
    await db.session.updateMany({
      where: { familyId: old.familyId },
      data: { revokedAt: new Date() },
    });
    ensure(false, 401, "Session reuse detected");
  }
  ensure(old.expiresAt > new Date() && old.user.active, 401, "Session expired");
  const refresh = randomBytes(48).toString("hex");
  const ok = await db.$transaction(async (tx) => {
    const claimed = await tx.session.updateMany({
      where: { id: old.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (claimed.count !== 1) return false;
    await tx.session.create({
      data: {
        tokenHash: hashToken(refresh),
        familyId: old.familyId,
        userId: old.userId,
        expiresAt: old.expiresAt,
      },
    });
    return true;
  });
  if (!ok) {
    await db.session.updateMany({
      where: { familyId: old.familyId },
      data: { revokedAt: new Date() },
    });
    ensure(false, 401, "Session reuse detected");
  }
  return {
    user: await publicUser(old.user),
    accessToken: accessToken(old.user),
    refresh,
  };
}
