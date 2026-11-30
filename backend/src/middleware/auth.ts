import type { RequestHandler } from "express";
import { timeAuth } from "../config/performance.js";
import { HttpError } from "../utils/errors.js";
import { authenticateAccessToken } from "../services/sessions.js";
export const auth: RequestHandler = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) throw new HttpError(401, "Please sign in again");
    const { user, session } = await timeAuth(() =>
      authenticateAccessToken(token),
    );
    req.authSession = session;
    if (
      user.mustChangePassword &&
      ![
        "/auth/me",
        "/auth/password",
        "/auth/activity",
        "/auth/session",
      ].includes(req.path)
    )
      return next(new HttpError(403, "Change your temporary password first"));
    req.user = {
      id: user.id,
      role: user.role,
      departmentId: user.departmentId,
    };
    next();
  } catch (err) {
    next(err);
  }
};
export const roles =
  (...allowed: string[]): RequestHandler =>
  (req, res, next) =>
    allowed.includes(req.user.role)
      ? next()
      : next(new HttpError(403, "Permission denied"));
