import { Server } from "socket.io";
import type { Server as HttpServer } from "node:http";
import { origins } from "../config/index.js";
import { access } from "../modules/roles/access.js";
import {
  authenticateAccessToken,
  requireLiveSession,
} from "../services/sessions.js";
export let io: Server | undefined;
export function setupSockets(server: HttpServer) {
  io = new Server(server, { cors: { origin: origins, credentials: true } });
  io.use(async (socket, next) => {
    try {
      const { user, session, claims } = await authenticateAccessToken(
        socket.handshake.auth.token,
      );
      if (
        user.mustChangePassword ||
        !(await access(user.role)).includes("notifications")
      )
        throw Error();
      socket.data.userId = user.id;
      socket.data.expiresAt = claims.exp * 1000;
      socket.data.familyId = session.familyId;
      socket.data.version = claims.version;
      next();
    } catch {
      next(new Error("Unauthorized"));
    }
  });
  io.on("connection", (socket) => {
    socket.join(socket.data.userId);
    socket.join(`session:${socket.data.familyId}`);
    let checking = false;
    const sessionCheck = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        await requireLiveSession(
          socket.data.familyId,
          socket.data.userId,
          socket.data.version,
        );
      } catch {
        socket.disconnect(true);
      } finally {
        checking = false;
      }
    }, 5000);
    sessionCheck.unref();
    const timeout = setTimeout(
      () => socket.disconnect(true),
      Math.max(0, socket.data.expiresAt - Date.now()),
    );
    timeout.unref();
    socket.on("disconnect", () => {
      clearTimeout(timeout);
      clearInterval(sessionCheck);
    });
  });
}
export function emitNotification(userId: string, data: unknown) {
  io?.to(userId).emit("notification", data);
}
