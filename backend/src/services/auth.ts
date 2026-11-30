import { randomBytes, randomUUID, createHash } from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import type { User } from "@prisma/client";
import { db, env } from "../config/index.js";
import { ensure } from "../utils/errors.js";
import { sendTelegramAlert } from "./telegram.js";
import {
  requireLiveSession,
  sessionInfo,
  sessionLifetimeMs,
  revokeSessionFamily,
} from "./sessions.js";
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
import { permissions } from "../modules/roles/access.js";
export const publicUser = async (
  u: import("./sessions.js").SessionUser,
  grants?: Awaited<ReturnType<typeof permissions>>,
) => ({
  id: u.id,
  ...(grants ?? (await permissions(u.role))),
  mustChangePassword: u.mustChangePassword,
  email: u.email,
  name: u.name,
  role: u.role,
  departmentId: u.departmentId,
  idleTimeoutMinutes: u.idleTimeoutMinutes,
});
export const accessToken = (u: User, familyId: string) =>
  jwt.sign(
    { version: u.credentialVersion, sid: familyId, tokenUse: "access" },
    env.JWT_SECRET,
    {
      subject: u.id,
      expiresIn: "5m",
      jwtid: randomUUID(),
      issuer: "bgroceries",
      audience: "bgroceries-web",
      algorithm: "HS256",
    },
  );
export async function login(email: string, password: string) {
  const u = await db.user.findUnique({ where: { email: email.toLowerCase() } });
  ensure(
    u?.active && (await argon2.verify(u.passwordHash, password)),
    401,
    "Invalid email or password",
  );
  const refresh = randomBytes(48).toString("hex");
  const familyId = randomUUID();
  const session = await db.$transaction(async (tx) => {
    await tx.sessionFamily.create({ data: { id: familyId, userId: u.id } });
    return tx.session.create({
      data: {
        tokenHash: hashToken(refresh),
        familyId,
        userId: u.id,
        credentialVersion: u.credentialVersion,
        expiresAt: new Date(Date.now() + sessionLifetimeMs),
      },
    });
  });
  await sendTelegramAlert({
    name: u.name,
    status: "Logged in",
    time: new Date(),
    kind: "New",
  });
  return {
    user: await publicUser(u),
    accessToken: accessToken(u, session.familyId),
    refresh,
    session: sessionInfo(session, u),
  };
}
export async function rotate(token: string) {
  const old = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  ensure(old, 401, "Invalid session");
  if (old.revokedAt) {
    await revokeSessionFamily(old.familyId);
    ensure(false, 401, "Session reuse detected");
  }
  await requireLiveSession(old.familyId, old.userId, old.credentialVersion);
  const refresh = randomBytes(48).toString("hex");
  const ok = await db.$transaction(async (tx) => {
    const claimed = await tx.session.updateMany({
      where: {
        id: old.id,
        revokedAt: null,
        family: { revokedAt: null },
        expiresAt: { gt: new Date() },
        lastActivityAt: {
          gt: new Date(Date.now() - old.user.idleTimeoutMinutes * 60000),
        },
        user: { active: true, credentialVersion: old.user.credentialVersion },
      },
      data: { revokedAt: new Date() },
    });
    if (claimed.count !== 1) return false;
    const latest = await tx.session.findUniqueOrThrow({
      where: { id: old.id },
    });
    return tx.session.create({
      data: {
        tokenHash: hashToken(refresh),
        familyId: old.familyId,
        userId: old.userId,
        credentialVersion: old.credentialVersion,
        expiresAt: old.expiresAt,
        lastActivityAt: latest.lastActivityAt,
      },
    });
  });
  if (!ok) {
    await revokeSessionFamily(old.familyId);
    ensure(false, 401, "Session reuse detected");
  }
  return {
    user: await publicUser(old.user),
    accessToken: accessToken(old.user, old.familyId),
    refresh,
    session: sessionInfo(ok, old.user),
  };
}
