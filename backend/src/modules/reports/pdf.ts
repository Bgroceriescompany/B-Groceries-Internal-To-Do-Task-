import PDFDocument from "pdfkit";
import {
  displayValue,
  exportHeader,
  localDate,
  metrics,
  type Report,
} from "./export-format.js";

const ink = "#19352F";
const muted = "#49665D";
const accent = "#20564A";
const margin = 38;

export function writeReportPdf(
  title: string,
  report: Report,
  font: Buffer,
  output: NodeJS.WritableStream,
) {
  const { headers, values, summary } = report;
  const comparison = headers.some((header) => header.endsWith("%"));
  const pdf = new PDFDocument({
    size: "A4",
    layout: comparison ? "landscape" : "portrait",
    margins: { left: margin, right: margin, top: 68, bottom: 38 },
    info: { Title: title + " report", Author: "B'GROCERIES" },
  });
  pdf.pipe(output);
  pdf.font(font);
  const width = pdf.page.width - margin * 2;
  const bottom = pdf.page.height - pdf.page.margins.bottom;
  let page = 0;
  const pageHeader = () => {
    page++;
    pdf
      .fontSize(10)
      .fillColor(accent)
      .text("B’GROCERIES", margin, 24, { lineBreak: false });
    const label = title + "   /   " + page;
    pdf
      .fillColor(muted)
      .text(label, margin + width - pdf.widthOfString(label), 24, {
        lineBreak: false,
      });
    pdf.rect(margin, 48, width, 1).fill("#B6CDC3");
    pdf.x = margin;
    pdf.y = pdf.page.margins.top;
    pdf.fontSize(10).fillColor(ink);
  };
  pdf.on("pageAdded", pageHeader);
  pageHeader();
  pdf.fontSize(23).text(title + " report");
  const generated = localDate(new Date())
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  pdf
    .fontSize(10)
    .fillColor(muted)
    .text(
      values.length.toLocaleString("en-US") +
        (values.length === 1 ? " record" : " records") +
        "   |   " +
        generated +
        " (UTC+7)",
    );
  pdf.moveDown(0.7);
  if (summary) {
    const stats = metrics.map(
      ([key, label]) =>
        label.replace(" %", "") +
        "  " +
        summary[key] +
        (label.endsWith("%") ? "%" : ""),
    );
    pdf.fillColor(accent).text(stats.slice(0, 4).join("     ·     "));
    pdf.text(stats.slice(4).join("     ·     ")).moveDown();
  }
  if (!values.length) {
    pdf.fillColor(muted).text("This report has no records.");
  } else if (comparison) {
    // Give names and job positions more space than numeric KPI columns.
    const weights = headers.map((h) =>
      ["Department", "Position", "Name"].includes(h) ? 2.3 : 1,
    );
    const units = weights.reduce<number>((a, b) => a + b, 0);
    pdf.fontSize(10);
    const minimums = headers.map(
      (header) =>
        Math.max(...header.split(" ").map((word) => pdf.widthOfString(word))) +
        14,
    );
    const remaining = width - minimums.reduce((a, b) => a + b, 0);
    const widths = weights.map((w, i) => minimums[i] + (remaining * w) / units);
    const paintRow = (cells: string[], heading: boolean, shaded: boolean) => {
      pdf.fontSize(10);
      const height =
        Math.max(
          ...cells.map((text, i) =>
            pdf.heightOfString(text, { width: widths[i] - 12 }),
          ),
        ) + 12;
      if (!heading && pdf.y + height > bottom) {
        pdf.addPage();
        paintRow(headers, true, false);
      }
      const top = pdf.y;
      if (heading || shaded)
        pdf.rect(margin, top, width, height).fill(heading ? accent : "#EDF5F0");
      let x = margin;
      cells.forEach((text, i) => {
        pdf.fillColor(heading ? "#FFFFFF" : ink).text(text, x + 6, top + 6, {
          width: widths[i] - 12,
          align: weights[i] === 1 ? "right" : "left",
        });
        x += widths[i];
      });
      pdf.x = margin;
      pdf.y = top + height;
    };
    paintRow(headers, true, false);
    values.forEach((row, i) =>
      paintRow(
        row.map((v, col) =>
          v === "" ? "—" : String(v) + (headers[col].endsWith("%") ? "%" : ""),
        ),
        false,
        i % 2 === 0,
      ),
    );
  } else {
    for (const [index, row] of values.entries()) {
      const heading = index + 1 + ".   " + displayValue(headers[0], row[0]);
      pdf.fontSize(14);
      if (pdf.y + pdf.heightOfString(heading, { width }) + 55 > bottom)
        pdf.addPage();
      pdf.rect(margin, pdf.y, width, 1).fill("#B6CDC3");
      pdf.y += 7;
      pdf
        .fontSize(14)
        .fillColor(accent)
        .text(heading, margin, pdf.y, { width })
        .moveDown(0.3);
      for (let i = 1; i < headers.length; i++) {
        if (row[i] === "") continue;
        if (pdf.y + 24 > bottom) pdf.addPage();
        const y = pdf.y;
        pdf
          .fontSize(9)
          .fillColor(muted)
          .text(exportHeader(headers[i]), margin, y, { width: 112 });
        const labelBottom = pdf.y;
        const startPage = page;
        pdf
          .fontSize(10)
          .fillColor(ink)
          .text(String(displayValue(headers[i], row[i])), margin + 122, y, {
            width: width - 122,
          });
        pdf.y = (page === startPage ? Math.max(labelBottom, pdf.y) : pdf.y) + 3;
      }
      pdf.x = margin;
      pdf.y += 9;
    }
  }
  pdf.end();
}
