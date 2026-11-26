import { reportData } from "./data.js";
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

export const previewReport: RequestHandler = async (req, res) => {
  const source = reportSource(req.query.module, req.user, res.locals.modules);
  const { page, limit } = pageInput.parse(req.query);
  const { headers, values, summary } = await reportData(source, req.user);
  const start = (page - 1) * limit;
  res.json({
    headers,
    rows: values.slice(start, start + limit),
    total: values.length,
    summary,
  });
};

export const exportReport: RequestHandler = async (req, res) => {
  const format = z.enum(["csv", "xlsx", "pdf"]).parse(req.params.format);
  const source = reportSource(req.query.module, req.user, res.locals.modules);
  const { headers, values } = await reportData(source, req.user);
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="bgroceries-' + source + "." + format + '"',
  );
  res.setHeader("Cache-Control", "no-store");
  if (format === "csv") {
    res.type("text/csv; charset=utf-8");
    const cell = (v: unknown) =>
      '"' +
      String(v)
        .replace(/^[=+@\-\t\r]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    res.send(
      "﻿" + [headers, ...values].map((r) => r.map(cell).join(",")).join("\r\n"),
    );
  } else if (format === "xlsx") {
    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(source, {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    sheet.addRow(headers);
    values.forEach((r) => sheet.addRow(r));
    sheet.getRow(1).font = { bold: true };
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: headers.length },
    };
    sheet.columns.forEach((column, index) => {
      const long = ["Description", "Comment", "Message"].includes(
        headers[index],
      );
      column.width = long ? 55 : Math.max(20, headers[index].length + 3);
      if (long) column.alignment = { wrapText: true, vertical: "top" };
    });
    res.type(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    await workbook.xlsx.write(res);
    res.end();
  } else {
    const { default: PDFDocument } = await import("pdfkit");
    res.type("application/pdf");
    const pdf = new PDFDocument({ margin: 40 });
    pdf.pipe(res);
    const builtFont = new URL(
      "../../../../assets/NotoSansKhmer-Regular.ttf",
      import.meta.url,
    );
    pdf.font(
      req.app.locals.reportFont ??
        req.app.locals.loadReportFont?.() ??
        (existsSync(builtFont)
          ? readFileSync(builtFont)
          : readFileSync(
              new URL(
                "../../../assets/NotoSansKhmer-Regular.ttf",
                import.meta.url,
              ),
            )),
    );
    pdf.fontSize(20).text("B’GROCERIES | " + source);
    pdf
      .fontSize(10)
      .text(
        "Generated " +
          new Date().toISOString() +
          " | " +
          values.length +
          " records (maximum 10,000)",
      );
    for (const row of values) {
      if (pdf.y > pdf.page.height - 120) pdf.addPage();
      pdf.moveDown().fontSize(13).text(String(row[0]));
      pdf.fontSize(10);
      for (let index = 1; index < headers.length; index++) {
        if (row[index] !== "") pdf.text(`${headers[index]}: ${row[index]}`);
      }
    }
    pdf.end();
  }
};
