import multer from "multer";
import { mkdir, writeFile, unlink, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { RequestHandler } from "express";
import { z } from "zod";
import { db, onVercel } from "../../config/index.js";
import { taskRepository, taskScope } from "../../repositories/tasks.js";
import { ensure } from "../../utils/errors.js";
export const attachmentLimitMb = onVercel ? 4 : 10;
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: attachmentLimitMb * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) =>
    cb(
      null,
      ["application/pdf", "image/png", "image/jpeg"].includes(file.mimetype),
    ),
}).single("file");
export const saveUpload: RequestHandler = async (req, res) => {
  const task = await taskRepository.find(
    z.string().uuid().parse(req.params.id),
    req.user,
  );
  ensure(task, 404, "Task not found");
  const f = req.file;
  ensure(f, 400, `Upload a PDF, PNG, or JPEG up to ${attachmentLimitMb} MB`);
  const b = f.buffer;
  const valid =
    f.mimetype === "application/pdf"
      ? b.subarray(0, 5).toString() === "%PDF-"
      : f.mimetype === "image/png"
        ? b
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : b[0] === 255 && b[1] === 216 && b[2] === 255;
  ensure(valid, 400, "File contents do not match its type");
  const filename = randomUUID();
  const target = path.resolve("uploads", filename);
  if (!onVercel) {
    await mkdir("uploads", { recursive: true });
    await writeFile(target, b, { flag: "wx" });
  }
  try {
    const file = await db.$transaction(async (tx) => {
      const attachment = await tx.attachment.create({
        data: {
          taskId: task.id,
          name: path.basename(f.originalname).slice(0, 200),
          path: filename,
          ...(onVercel ? { contents: Uint8Array.from(b) } : {}),
          mime: f.mimetype,
          size: f.size,
        },
        select: { id: true, name: true, mime: true, size: true },
      });
      await tx.audit.create({
        data: {
          actorId: req.user.id,
          action: "ATTACHMENT_CREATED",
          entityId: attachment.id,
        },
      });
      return attachment;
    });
    res.status(201).json(file);
  } catch (e) {
    if (!onVercel) await unlink(target).catch(() => {});
    throw e;
  }
};
export const downloadUpload: RequestHandler = async (req, res) => {
  const attachment = await db.attachment.findFirst({
    where: {
      id: z.string().uuid().parse(req.params.id),
      task: taskScope(req.user),
    },
  });
  ensure(attachment, 404, "File not found");
  ensure(
    attachment.contents || !onVercel,
    404,
    "File is stored on the original host",
  );
  res
    .type(attachment.mime)
    .attachment(attachment.name)
    .send(
      attachment.contents
        ? Buffer.from(attachment.contents)
        : await readFile(
            path.resolve("uploads", path.basename(attachment.path)),
          ),
    );
};
