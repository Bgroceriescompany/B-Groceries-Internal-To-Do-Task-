import { reportData } from "./data.js";
import { ensure } from "../../utils/errors.js";
import { existsSync, readFileSync } from "node:fs";
import type { RequestHandler } from "express";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { db } from "../../config/index.js";
import { taskScope } from "../../repositories/tasks.js";
import { z } from "zod";
export const exportReport: RequestHandler = async (req, res) => {
  const format = z.enum(["csv", "xlsx", "pdf"]).parse(req.params.format);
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
    .parse(req.query.module);
  ensure(
    source === "roles"
      ? req.user.role === "ADMIN"
      : res.locals.modules.includes(
          ["positions", "personal"].includes(source) ? "kpis" : source,
        ),
    403,
    "Module access denied",
  );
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
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(source);
    sheet.addRow(headers);
    values.forEach((r) => sheet.addRow(r));
    sheet.getRow(1).font = { bold: true };
    sheet.columns.forEach((c) => (c.width = 25));
    res.type(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    await workbook.xlsx.write(res);
    res.end();
  } else {
    res.type("application/pdf");
    const pdf = new PDFDocument({ margin: 40 });
    pdf.pipe(res);
    const builtFont = new URL(
      "../../../../assets/NotoSansKhmer-Regular.ttf",
      import.meta.url,
    );
    pdf.font(
      req.app.locals.reportFont ??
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
    pdf.moveDown().text(headers.join(" | "));
    for (const row of values) {
      if (pdf.y > 710) pdf.addPage();
      pdf.moveDown().fontSize(10).text(row.join(" | "));
    }
    pdf.end();
  }
};
