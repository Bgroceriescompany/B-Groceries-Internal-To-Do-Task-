import express from "express";
import { performanceMonitor } from "./config/performance.js";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { pinoHttp } from "pino-http";
import swaggerUi from "swagger-ui-express";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";
import { db, logger, isAllowedOrigin } from "./config/index.js";
import { runScheduledMaintenance } from "./jobs/vercel-maintenance.js";
import { attachmentLimitMb } from "./modules/tasks/uploads.js";
import { router } from "./routes/index.js";
import { HttpError } from "./utils/errors.js";
import { openapi } from "./modules/reports/openapi.js";
export const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(performanceMonitor(logger));
app.use(helmet());
app.use(
  cors((req, cb) =>
    cb(null, {
      origin: isAllowedOrigin(req.headers.origin, req.headers.host),
      credentials: true,
    }),
  ),
);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req: (req) => ({ id: req.id, method: req.method }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  }),
);
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(
  rateLimit({
    windowMs: 60000,
    limit: 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
);
app.get(["/health", "/api/health"], async (req, res) => {
  try {
    await db.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});
app.get("/api/openapi.json", (req, res) => res.json(openapi));
app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openapi));
app.get("/api/maintenance", runScheduledMaintenance);
app.use(
  "/api",
  (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  },
  router,
);
app.use((req, res) => res.status(404).json({ message: "Not found" }));
app.use(((err: any, req: any, res: any, next: any) => {
  if (res.headersSent) return next(err);
  if (err instanceof ZodError)
    return res
      .status(400)
      .json({ message: "Invalid request", errors: err.flatten() });
  if (err instanceof HttpError)
    return res.status(err.status).json({ message: err.message });
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002")
      return res.status(409).json({ message: "Record already exists" });
    if (err.code === "P2003")
      return res
        .status(400)
        .json({ message: "Referenced record does not exist" });
    if (err.code === "P2025")
      return res.status(404).json({ message: "Record not found" });
  }
  if (err.code === "LIMIT_FILE_SIZE")
    return res
      .status(413)
      .json({ message: `File exceeds ${attachmentLimitMb} MB` });
  if (err instanceof multer.MulterError)
    return res.status(400).json({ message: "Invalid attachment upload" });
  if (err.type === "entity.parse.failed")
    return res.status(400).json({ message: "Invalid JSON" });
  logger.error(
    {
      errorType: err instanceof Error ? err.name : "Unknown",
      code:
        typeof err.code === "string" && /^[A-Z0-9_]{1,20}$/.test(err.code)
          ? err.code
          : undefined,
    },
    "Request failed",
  );
  res.status(500).json({ message: "Unexpected server error" });
}) as express.ErrorRequestHandler);
