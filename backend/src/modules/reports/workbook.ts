import ExcelJS from "exceljs";
import {
  displayValue,
  exportHeader,
  isDate,
  localDate,
  metrics,
  type Report,
} from "./export-format.js";

function addSheet(
  book: ExcelJS.Workbook,
  title: string,
  headers: string[],
  values: Report["values"],
) {
  const sheet = book.addWorksheet(title, {
    views: [
      {
        state: "frozen",
        ySplit: 1,
        xSplit: headers.length > 6 ? 1 : 0,
        showGridLines: false,
      },
    ],
    pageSetup: {
      orientation: headers.length > 4 ? "landscape" : "portrait",
      paperSize: 9,
      fitToPage: true,
      fitToWidth: headers.length > 10 ? 2 : 1,
      fitToHeight: 0,
      printTitlesRow: "1:1",
    },
  });
  sheet.headerFooter.oddHeader = "&L" + title + " report&RB'GROCERIES";
  sheet.headerFooter.oddFooter = "&RPage &P of &N";
  const labels = headers.map(exportHeader);
  const widths = labels.map((label) => Math.max(14, label.length + 5));
  const heading = sheet.addRow(labels);
  heading.height = 30;
  heading.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF20564A" },
    };
    cell.alignment = { vertical: "middle", indent: 1 };
  });
  for (const valuesRow of values) {
    const row = sheet.addRow([]);
    valuesRow.forEach((value, i) => {
      const header = headers[i];
      const cell = row.getCell(i + 1);
      const text = displayValue(header, value);
      if (isDate(header) && value !== "") {
        cell.value = localDate(String(value));
        cell.numFmt = "yyyy-mm-dd hh:mm:ss";
      } else if (header.endsWith("%") && typeof value === "number") {
        cell.value = value / 100;
        cell.numFmt = "0%";
      } else {
        cell.value = text === "" ? null : text;
      }
      for (const line of String(text).split(/\r?\n/))
        widths[i] = Math.max(widths[i], Math.min(60, line.length + 3));
      cell.alignment = { vertical: "top", wrapText: true };
      if (row.number % 2 === 0)
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF0F6F3" },
        };
    });
  }
  sheet.columns.forEach((col, i) => {
    col.width = widths[i];
  });
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: sheet.rowCount, column: headers.length },
  };
  return sheet;
}

export function reportWorkbook(title: string, report: Report) {
  const book = new ExcelJS.Workbook();
  book.title = title + " report";
  book.creator = "B'GROCERIES";
  addSheet(book, title, report.headers, report.values);
  if (report.summary) {
    const summary = report.summary;
    const sheet = addSheet(
      book,
      "KPI summary",
      ["Metric", "Value"],
      metrics.map(([key, label]) => [label, summary[key]]),
    );
    metrics.forEach(([, label], i) => {
      if (label.endsWith("%")) {
        const cell = sheet.getCell(i + 2, 2);
        cell.value = Number(cell.value) / 100;
        cell.numFmt = "0%";
      }
    });
  }
  return book;
}
