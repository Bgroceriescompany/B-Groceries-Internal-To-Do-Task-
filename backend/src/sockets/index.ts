import { Server } from "socket.io";
import type { Server as HttpServer } from "node:http";
import jwt from "jsonwebtoken";
import { db, env, origins } from "../config/index.js";
import { access } from "../modules/roles/access.js";
export let io: Server | undefined;
export function setupSockets(server: HttpServer) {
  io = new Server(server, { cors: { origin: origins, credentials: true } });
  io.use(async (socket, next) => {
    try {
      const p = jwt.verify(socket.handshake.auth.token, env.JWT_SECRET, {
        algorithms: ["HS256"],
        issuer: "bgroceries",
        audience: "bgroceries-web",
      }) as jwt.JwtPayload;
      const user = await db.user.findUnique({ where: { id: p.sub } });
      if (
        !user?.active ||
        user.mustChangePassword ||
        user.credentialVersion !== (p.version ?? 0) ||
        !(await access(user.role)).includes("notifications")
      )
        throw Error();
      socket.data.userId = user.id;
      socket.data.expiresAt = Number(p.exp) * 1000;
      next();
    } catch {
      next(new Error("Unauthorized"));
    }
  });
  io.on("connection", (socket) => {
    socket.join(socket.data.userId);
    const timeout = setTimeout(
      () => socket.disconnect(true),
      Math.max(0, socket.data.expiresAt - Date.now()),
    );
    timeout.unref();
    socket.on("disconnect", () => clearTimeout(timeout));
  });
}
export function emitNotification(userId: string, data: unknown) {
  io?.to(userId).emit("notification", data);
}
