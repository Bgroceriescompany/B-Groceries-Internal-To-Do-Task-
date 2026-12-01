import { readOptions } from "../queryUpdates";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Download, List, LayoutDashboard, type LucideIcon } from "lucide-react";
import { Button } from "./ui/button";
import { Badge, Pagination } from "./ListControls";
import { api } from "../api";
const reportSummary = [
  ["total", "totalTasks"],
  ["completed", "completed"],
  ["inReview", "inReview"],
  ["overdue", "overdue"],
  ["completionRate", "completionRate"],
  ["onTimeRate", "onTimeRate"],
  ["weightedScore", "weightedScore"],
] as const;
const reportHeaders: Record<string, string> = {
  Title: "title",
  Description: "description",
  Name: "name",
  Department: "department",
  Assignee: "assignee",
  Position: "position",
  "Assigned by": "assignedBy",
  Status: "status",
  Priority: "priority",
  "Start date": "startDate",
  "Due date": "due",
  "Completed on": "completedOn",
  "Created on": "reportCreatedOn",
  Date: "reportDate",
  Weight: "weight",
  "Repeat (days)": "reportRepeatDays",
  People: "employees",
  Members: "employees",
  Assigned: "totalTasks",
  Total: "totalTasks",
  Tasks: "tasks",
  Approved: "completed",
  "In review": "IN_REVIEW",
  Overdue: "overdue",
  "Completion %": "completionRate",
  "On time %": "onTimeRate",
  "Weighted score %": "weightedScore",
  Email: "email",
  Role: "role",
  Active: "active",
  Reviewer: "reportReviewer",
  Decision: "reportDecision",
  Comment: "comment",
  Message: "reportMessage",
  Read: "read",
  Actor: "name",
  Action: "reportAction",
  Entity: "reportEntity",
  Modules: "modules",
  Modify: "modifyAccess",
};
type ReportPreview = {
  headers: string[];
  rows: (string | number)[][];
  total: number;
  summary?: Record<(typeof reportSummary)[number][0], number>;
};
export default function ReportExplorer({
  reportIcons,
  sources,
  download,
}: {
  reportIcons: Record<string, LucideIcon>;
  sources: string[];
  download: (url: string, name: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [selection, setSelection] = useState(sources[0] ?? "");
  const source = sources.includes(selection) ? selection : (sources[0] ?? "");
  const [layout, setLayout] = useState<"table" | "cards">("table");
  const [page, setPage] = useState(1);
  const [person, setPerson] = useState("");
  const assigneeId = source === "tasks" ? person || undefined : undefined;
  const people = useQuery<{ id: string; name: string; email: string }[]>({
    queryKey: ["report-assignees"],
    enabled: source === "tasks",
    queryFn: async () => (await api.get("/reports/assignees")).data,
  });
  const limit = 20;
  const report = useQuery<ReportPreview>({
    enabled: !!source,
    staleTime: 30000,
    queryKey: ["report-preview", source, page, assigneeId],
    queryFn: async (ctx) =>
      (
        await api.get("/reports/preview", {
          params: { module: source, page, limit, assigneeId },
          ...readOptions(ctx),
        })
      ).data,
  });
  const selectSource = (next: string) => {
    setSelection(next);
    setPage(1);
    setLayout("table");
  };
  const headerLabel = (header: string) =>
    t(reportHeaders[header] ?? header, { defaultValue: header });
  const formatCell = (header: string, value: string | number) => {
    if (value === "") return "—";
    if (["Status", "Priority", "Decision", "Role"].includes(header))
      return <Badge value={String(value)} />;
    if (header === "Read") return t(value === "true" ? "read" : "unread");
    if (
      ["Date", "Start date", "Due date", "Completed on", "Created on"].includes(
        header,
      )
    ) {
      return new Date(value).toLocaleString(
        i18n.language === "km" ? "km-KH" : "en-GB",
      );
    }
    return header.endsWith("%") ? value + "%" : value;
  };
  const data = report.data;
  return (
    <section className="panel reports-panel">
      <label className="report-source-picker">
        {t("modules")}
        <select value={source} onChange={(event) => selectSource(event.target.value)}>
          {sources.map(key => <option key={key} value={key}>{t(key)}</option>)}
        </select>
      </label>
      <div className="report-modules" role="group" aria-label={t("modules")}>
        {sources.map((module) => {
          const Icon = reportIcons[module];
          return (
            <Button
              key={module}
              variant={source === module ? "default" : "outline"}
              aria-pressed={source === module}
              onClick={() => selectSource(module)}
            >
              <Icon size={17} aria-hidden="true" className="shrink-0" />
              <span>{t(module)}</span>
            </Button>
          );
        })}
      </div>
      <div className="report-controls">
        {source && <h2>{t("moduleReport", { module: t(source) })}</h2>}
        {source === "tasks" && (
          <label>
            {t("assignee")}
            <select
              value={person}
              onChange={(e) => {
                setPerson(e.target.value);
                setPage(1);
              }}
            >
              <option value="">{t("allAssignees")}</option>
              {people.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.email})
                </option>
              ))}
            </select>
            {people.isError && (
              <button onClick={() => people.refetch()}>{t("retry")}</button>
            )}
          </label>
        )}
        <div className="report-exports" role="group" aria-label={t("export")}>
          {[
            ["xlsx", "Excel"],
            ["csv", "CSV"],
            ["pdf", "PDF"],
          ].map(([format, label]) => (
            <Button
              key={format}
              size="sm"
              variant="outline"
              disabled={!source}
              aria-label={`${t("export")} ${label}`}
              onClick={() =>
                download(
                  `/reports/${format}?module=${source}${assigneeId ? "&assigneeId=" + assigneeId : ""}`,
                  `bgroceries-${source}${assigneeId ? "-" + assigneeId : ""}.${format}`,
                )
              }
            >
              <Download size={16} /> {label}
            </Button>
          ))}
        </div>
      </div>
      {report.isError ? (
        <div className="report-feedback">
          <p role="alert">{t("accessError")}</p>
          <Button size="sm" variant="outline" onClick={() => report.refetch()}>
            {t("retry")}
          </Button>
        </div>
      ) : report.isLoading ? (
        <p className="report-feedback" role="status">
          {t("loading")}
        </p>
      ) : data ? (
        <>
          <dl className="report-summary">
            {source !== "tasks" && (
              <div>
                <dt>{t("reportRecords")}</dt>
                <dd>{data.total}</dd>
              </div>
            )}
            {data.summary &&
              reportSummary.map(([key, label]) => (
                <div key={key}>
                  <dt>{t(label)}</dt>
                  <dd>
                    {data.summary?.[key]}
                    {key.endsWith("Rate") || key === "weightedScore" ? "%" : ""}
                  </dd>
                </div>
              ))}
          </dl>
          <div className="report-view-controls">
            <div
              className="status-pills"
              role="group"
              aria-label={t("reportView")}
            >
              <button
                aria-pressed={layout === "table"}
                onClick={() => setLayout("table")}
              >
                <List size={16} /> {t("reportTable")}
              </button>
              <button
                aria-pressed={layout === "cards"}
                onClick={() => setLayout("cards")}
              >
                <LayoutDashboard size={16} /> {t("reportCards")}
              </button>
            </div>
          </div>
          {layout === "table" ? (
            <div
              className="table-scroll report-table"
              tabIndex={0}
              aria-label={t("reportTable")}
            >
              <table>
                <thead>
                  <tr>
                    {data.headers.map((column) => (
                      <th key={column} scope="col">
                        {headerLabel(column)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {!data.rows.length && (
                    <tr>
                      <td colSpan={data.headers.length}>
                        {t("reportNoRecords")}
                      </td>
                    </tr>
                  )}
                  {data.rows.map((row, index) => (
                    <tr key={index}>
                      {data.headers.map((column, columnIndex) => (
                        <td
                          key={column}
                          className={
                            [
                              "Description",
                              "Comment",
                              "Message",
                              "Title",
                            ].includes(column)
                              ? "report-long-cell"
                              : undefined
                          }
                        >
                          {formatCell(column, row[columnIndex])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : !data.rows.length ? (
            <p className="report-feedback">{t("reportNoRecords")}</p>
          ) : (
            <div className="report-card-grid">
              {data.rows.map((row, index) => (
                <article className="report-record" key={index}>
                  <h3>{formatCell(data.headers[0], row[0])}</h3>
                  <dl>
                    {data.headers.slice(1).map((column, columnIndex) => (
                      <div key={column}>
                        <dt>{headerLabel(column)}</dt>
                        <dd>{formatCell(column, row[columnIndex + 1])}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          )}
          {data.total > limit && (
            <Pagination
              page={page}
              total={data.total}
              limit={limit}
              set={setPage}
            />
          )}
        </>
      ) : (
        <p className="report-feedback">{t("reportNoRecords")}</p>
      )}
    </section>
  );
}
