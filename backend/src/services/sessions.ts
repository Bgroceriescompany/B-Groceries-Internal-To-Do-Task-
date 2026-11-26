import jwt from "jsonwebtoken";
import { z } from "zod";
import type { Session, User } from "@prisma/client";
import { db, env } from "../config/index.js";
import { ensure, HttpError } from "../utils/errors.js";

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

export function sessionInfo(session: Session, user: User) {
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
  const session = await db.session.findFirst({
    where: { familyId, userId, revokedAt: null, family: { revokedAt: null } },
    include: { user: true },
  });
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
