import jwt from "jsonwebtoken";
import { z } from "zod";
import type { Session, User } from "@prisma/client";
import { table } from "../config/tables.js";
import { resolvePermissions } from "../modules/roles/access.js";
import { Prisma } from "@prisma/client";
import type { ReadFence } from "../config/read-routing.js";
import { db, env } from "../config/index.js";
import { ensure, HttpError } from "../utils/errors.js";

type SessionFields = Pick<
  Session,
  "id" | "familyId" | "expiresAt" | "lastActivityAt" | "credentialVersion"
>;
export type SessionUser = Pick<
  User,
  | "id"
  | "active"
  | "credentialVersion"
  | "idleTimeoutMinutes"
  | "mustChangePassword"
  | "departmentId"
  | "position"
  | "name"
  | "role"
  | "email"
>;
export type LiveSession = SessionFields &
  ReadFence & {
    user: SessionUser;
    grants: ReturnType<typeof resolvePermissions>;
  };

export const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const claimsInput = z.object({
  sub: z.string().uuid(),
  sid: z.string().uuid(),
  jti: z.string().uuid(),
  version: z.number().int().nonnegative(),
  tokenUse: z.literal("access"),
  iat: z.number().int(),
  exp: z.number().int(),
});

export function verifyAccessClaims(token: string) {
  try {
    const verified = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "bgroceries",
      audience: "bgroceries-web",
      maxAge: "5m",
      complete: true,
    });
    if (verified.header.typ !== "JWT") throw Error();
    const claims = claimsInput.parse(verified.payload);
    if (
      claims.exp <= claims.iat ||
      claims.exp - claims.iat > 300 ||
      claims.iat > Math.floor(Date.now() / 1000)
    )
      throw Error();
    return claims;
  } catch {
    throw new HttpError(401, "Please sign in again");
  }
}

export function sessionInfo(session: SessionFields, user: SessionUser) {
  return {
    id: session.familyId,
    idleTimeoutMinutes: user.idleTimeoutMinutes,
    idleExpiresAt: new Date(
      session.lastActivityAt.getTime() + user.idleTimeoutMinutes * 60000,
    ).toISOString(),
    absoluteExpiresAt: session.expiresAt.toISOString(),
  };
}

export async function requireLiveSession(
  familyId: string,
  userId: string,
  version: number,
) {
  const [row] = await db.$queryRaw<
    (SessionFields &
      ReadFence & {
        user: SessionUser;
        policy: { modules: string[]; modifyModules: string[] } | null;
      })[]
  >`
    SELECT ${env.READ_REPLICA_ENABLED ? Prisma.sql`pg_current_wal_insert_lsn()::text AS "primaryLsn",current_setting('neon.timeline_id',true) AS branch` : Prisma.sql`NULL::text AS "primaryLsn",NULL::text AS branch`}, s.id, s."familyId", s."expiresAt", s."lastActivityAt", s."credentialVersion",
      json_build_object('id',u.id,'active',u.active,'credentialVersion',u."credentialVersion",
        'idleTimeoutMinutes',u."idleTimeoutMinutes",'mustChangePassword',u."mustChangePassword",
        'departmentId',u."departmentId",'position',u.position,'name',u.name,'role',u.role,'email',u.email) AS "user",
      CASE WHEN p.role IS NOT NULL THEN json_build_object('modules',p.modules,'modifyModules',p."modifyModules") END AS policy
    FROM ${table("Session")} s JOIN ${table("SessionFamily")} f ON f.id=s."familyId"
    JOIN ${table("User")} u ON u.id=s."userId" LEFT JOIN ${table("RolePolicy")} p ON p.role=u.role
    WHERE s."familyId"=${familyId}::uuid AND s."userId"=${userId}::uuid
      AND s."revokedAt" IS NULL AND f."revokedAt" IS NULL LIMIT 1`;
  const session: LiveSession | undefined = row && {
    ...row,
    grants: resolvePermissions(row.user.role, row.policy),
  };
  const now = Date.now();
  ensure(
    session &&
      session.user.active &&
      session.credentialVersion === version &&
      session.user.credentialVersion === version,
    401,
    "Please sign in again",
  );
  if (
    session.expiresAt.getTime() <= now ||
    session.lastActivityAt.getTime() +
      session.user.idleTimeoutMinutes * 60000 <=
      now
  ) {
    await revokeSessionFamily(familyId);
    throw new HttpError(
      401,
      "Session expired after inactivity. Please sign in again",
    );
  }
  return session;
}

export async function revokeSessionFamily(familyId: string) {
  // This stable family record prevents concurrent refresh rotation from reviving a logout.
  const revokedAt = new Date();
  await db.$transaction([
    db.sessionFamily.updateMany({
      where: { id: familyId, revokedAt: null },
      data: { revokedAt },
    }),
    db.session.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt },
    }),
  ]);
}

export async function authenticateAccessToken(token: string) {
  const claims = verifyAccessClaims(token);
  const session = await requireLiveSession(
    claims.sid,
    claims.sub,
    claims.version,
  );
  return { claims, session, user: session.user };
}
