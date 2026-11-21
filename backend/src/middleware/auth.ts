import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { db, env } from "../config/index.js";
import { HttpError } from "../utils/errors.js";
export const auth: RequestHandler = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.replace(/^Bearer /, "");
    if (!token) throw new Error();
    const payload = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "bgroceries",
      audience: "bgroceries-web",
    }) as jwt.JwtPayload;
    const user = await db.user.findUnique({ where: { id: payload.sub } });
    if (!user?.active || (payload.version ?? 0) !== user.credentialVersion)
      throw new Error();
    if (
      user.mustChangePassword &&
      !["/auth/me", "/auth/password"].includes(req.path)
    )
      return next(new HttpError(403, "Change your temporary password first"));
    req.user = {
      id: user.id,
      role: user.role,
      departmentId: user.departmentId,
    };
    next();
  } catch {
    next(new HttpError(401, "Please sign in again"));
  }
};
export const roles =
  (...allowed: string[]): RequestHandler =>
  (req, res, next) =>
    allowed.includes(req.user.role)
      ? next()
      : next(new HttpError(403, "Permission denied"));
