import { createServer } from "node:http";
import { app } from "./app.js";
import { db, env, logger } from "./config/index.js";
import { setupSockets, io } from "./sockets/index.js";
const server = createServer(app);
setupSockets(server);
server.listen(env.PORT, () => logger.info({ port: env.PORT }, "API ready"));
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    io?.close();
    server.close(() => {
      void db.$disconnect().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  });
