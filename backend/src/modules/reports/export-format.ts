import type { reportData } from "./data.js";

export type Report = Awaited<ReturnType<typeof reportData>>;
export const reportTitles: Record<string, string> = {
  overview: "Overview",
  tasks: "Tasks",
  approvals: "Approvals",
  kpis: "Performance",
  departments: "Departments",
  employees: "Team members",
  notifications: "Notifications",
  audit: "Audit log",
  positions: "KPI by position",
  personal: "My KPI",
  roles: "Manage roles",
};
export const metrics = [
  ["total", "Total tasks"],
  ["completed", "Approved"],
  ["inReview", "In review"],
  ["overdue", "Overdue"],
  ["completionRate", "Completion %"],
  ["onTimeRate", "On time %"],
  ["weightedScore", "Weighted score %"],
] as const;
export const isDate = (header: string) =>
  ["Date", "Start date", "Due date", "Completed on", "Created on"].includes(
    header,
  );

// Excel dates have no time zone. Store the wall-clock time used by the workspace.
export function localDate(value: string | Date) {
  return new Date(new Date(value).getTime() + 7 * 60 * 60 * 1000);
}
export function exportHeader(header: string) {
  if (isDate(header)) return header + " (UTC+7)";
  if (header === "Active") return "Account status";
  if (header === "Read") return "Read status";
  return header;
}
export function displayValue(header: string, value: string | number) {
  if (typeof value === "number" || !value) return value;
  if (isDate(header))
    return localDate(value)
      .toISOString()
      .replace("T", " ")
      .replace(/(?:\.000)?Z$/, "");
  if (header === "Active") return value === "true" ? "Active" : "Inactive";
  if (header === "Read") return value === "true" ? "Read" : "Unread";
  if (["Status", "Decision", "Role", "Priority", "Action"].includes(header)) {
    const labels: Record<string, string> = {
      TODO: "To do",
      COMPLETED: "Approved",
      REJECTED: "Changes requested",
      ADMIN: "Administrator",
    };
    return (
      labels[value] ??
      value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ")
    );
  }
  return value;
}

export function reportCsv({ headers, values }: Report) {
  const quote = (value: string | number) => {
    const safe =
      typeof value === "string" && /^(?:\s*[=+@-]|[\t\r\n])/.test(value)
        ? "'" + value
        : String(value);
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return (
    "\uFEFF" +
    [
      headers.map(exportHeader).map(quote).join(","),
      ...values.map((row) =>
        row.map((v, i) => quote(displayValue(headers[i], v))).join(","),
      ),
    ].join("\r\n")
  );
}
