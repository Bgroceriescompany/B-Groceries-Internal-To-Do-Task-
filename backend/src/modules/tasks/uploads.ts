import multer from "multer";
import { mkdir, writeFile, unlink, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { RequestHandler } from "express";
import { z } from "zod";
import { db, onVercel } from "../../config/index.js";
import { createTaskAttachment, taskScope } from "../../repositories/tasks.js";
import { ensure, HttpError } from "../../utils/errors.js";
export const attachmentLimitMb = onVercel ? 4 : 10;
const attachmentGuidance = `Upload a PDF, PNG, or JPEG up to ${attachmentLimitMb} MB`;
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: attachmentLimitMb * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (
      ["application/pdf", "image/png", "image/jpeg"].includes(file.mimetype)
    ) {
      cb(null, true);
    } else {
      cb(new HttpError(400, attachmentGuidance));
    }
  },
}).single("file");
export function validatedAttachment(f: Express.Multer.File) {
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
  return {
    name: path.basename(f.originalname).slice(0, 200),
    path: randomUUID(),
    mime: f.mimetype,
    size: f.size,
  };
}
export const saveUpload: RequestHandler = async (req, res) => {
  const task = await db.task.findFirst({
    where: {
      AND: [
        { id: z.string().uuid().parse(req.params.id) },
        taskScope(req.user),
      ],
    },
    select: { id: true },
  });
  ensure(task, 404, "Task not found");
  const f = req.file;
  ensure(f, 400, attachmentGuidance);
  const data = validatedAttachment(f);
  const target = path.resolve("uploads", data.path);
  if (!onVercel) {
    await mkdir("uploads", { recursive: true });
    await writeFile(target, f.buffer, { flag: "wx" });
  }
  try {
    const file = await db.$transaction((tx) =>
      createTaskAttachment(tx, task.id, req.user.id, {
        ...data,
        ...(onVercel ? { contents: Uint8Array.from(f.buffer) } : {}),
      }),
    );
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
    .attachment(attachment.name)
    .type(attachment.mime)
    .send(
      attachment.contents
        ? Buffer.from(attachment.contents)
        : await readFile(
            path.resolve("uploads", path.basename(attachment.path)),
          ),
    );
};
