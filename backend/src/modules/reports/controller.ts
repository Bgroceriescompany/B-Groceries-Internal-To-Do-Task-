import { database } from "../../config/index.js";
import { reportData } from "./data.js";
import { reportTitles, reportCsv } from "./export-format.js";
import { ensure } from "../../utils/errors.js";
import { existsSync, readFileSync } from "node:fs";
import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { pageInput } from "../../validators/index.js";

function reportSource(
  module: unknown,
  user: Request["user"],
  granted: string[],
) {
  const source = z
    .enum([
      "tasks",
      "approvals",
      "overview",
      "kpis",
      "positions",
      "personal",
      "departments",
      "employees",
      "notifications",
      "audit",
      "roles",
    ])
    .default("tasks")
    .parse(module);
  ensure(
    source === "roles"
      ? user.role === "ADMIN"
      : granted.includes(
          ["positions", "personal"].includes(source) ? "kpis" : source,
        ),
    403,
    "Module access denied",
  );
  return source;
}

export const reportAssignees: RequestHandler = async (req, res) => {
  reportSource("tasks", req.user, res.locals.modules);
  const { role, id, departmentId } = req.user;
  const where =
    role === "EMPLOYEE"
      ? { id }
      : role === "MANAGER"
        ? {
            OR: [
              {
                departmentId:
                  departmentId ?? "00000000-0000-0000-0000-000000000000",
              },
              {
                tasks: {
                  some: {
                    departmentId:
                      departmentId ?? "00000000-0000-0000-0000-000000000000",
                  },
                },
              },
            ],
          }
        : {};
  res.json(
    await database.primary.user.findMany({
      where,
      select: { id: true, name: true, email: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  );
};

function loadReport(
  req: Request,
  source: ReturnType<typeof reportSource>,
  page?: { skip: number; take: number },
) {
  const assigneeId =
    source === "tasks"
      ? z.string().uuid().optional().parse(req.query.assigneeId)
      : undefined;
  if (["employees", "notifications", "roles", "approvals"].includes(source))
    return reportData(source, req.user, database.primary, page);
  return database.read(req, (reader) =>
    reportData(source, req.user, reader, page, assigneeId),
  );
}
export const previewReport: RequestHandler = async (req, res) => {
  const source = reportSource(req.query.module, req.user, res.locals.modules);
  const { page, limit } = pageInput.parse(req.query);
  const start = (page - 1) * limit;
  const { headers, values, summary, total } = await loadReport(req, source, {
    skip: start,
    take: limit,
  });
  res.json({
    headers,
    rows: total === undefined ? values.slice(start, start + limit) : values,
    total: total ?? values.length,
    summary,
  });
};

export const exportReport: RequestHandler = async (req, res) => {
  const format = z.enum(["csv", "xlsx", "pdf"]).parse(req.params.format);
  const source = reportSource(req.query.module, req.user, res.locals.modules);
  const report = await loadReport(req, source);
  const title = reportTitles[source];
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="bgroceries-' + source + "." + format + '"',
  );
  res.setHeader("Cache-Control", "no-store");
  if (format === "csv") {
    res.type("text/csv; charset=utf-8").send(reportCsv(report));
  } else if (format === "xlsx") {
    const { reportWorkbook } = await import("./workbook.js");
    res.type(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    await reportWorkbook(title, report).xlsx.write(res);
    res.end();
  } else {
    const { writeReportPdf } = await import("./pdf.js");
    const builtFont = new URL(
      "../../../../assets/NotoSansKhmer-Regular.ttf",
      import.meta.url,
    );
    const font =
      req.app.locals.reportFont ??
      req.app.locals.loadReportFont?.() ??
      (existsSync(builtFont)
        ? readFileSync(builtFont)
        : readFileSync(
            new URL(
              "../../../assets/NotoSansKhmer-Regular.ttf",
              import.meta.url,
            ),
          ));
    res.type("application/pdf");
    writeReportPdf(title, report, font, res);
  }
};
