import { expect, it } from "vitest";
import { reportCsv } from "../src/modules/reports/export-format.js";
import { reportWorkbook } from "../src/modules/reports/workbook.js";

const report = {
  headers: ["Name", "Description", "Date", "Completion %", "Read"],
  values: [
    ["=example", 'Count "A, B"\nសួស្តី', "2026-11-27T20:15:00.000Z", 75, "false"],
  ],
};

it("exports sortable local dates and safely quoted multiline CSV fields", () => {
  expect(reportCsv(report)).toBe(
    '\uFEFF"Name","Description","Date (UTC+7)","Completion %","Read status"\r\n' +
      '"\'=example","Count ""A, B""\nសួស្តី","2026-11-28 03:15:00","75","Unread"',
  );
});

it("keeps Excel dates, percentages and text usable under the header filters", () => {
  const sheet = reportWorkbook("Overview", report).worksheets[0];
  expect(sheet.getCell("A2").value).toBe("=example");
  expect(sheet.getCell("C2").value).toEqual(
    new Date("2026-11-28T03:15:00.000Z"),
  );
  expect(sheet.getCell("D2").value).toBe(0.75);
  expect(sheet.getCell("D2").numFmt).toBe("0%");
  expect(sheet.autoFilter).toEqual({
    from: { row: 1, column: 1 },
    to: { row: 2, column: 5 },
  });
});
