import { DataForm } from "./components/DataForm";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  lazy,
  Suspense,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { io } from "socket.io-client";
import {
  LayoutDashboard,
  ClipboardList,
  CheckCheck,
  Building2,
  BriefcaseBusiness,
  ContactRound,
  type LucideIcon,
  Users,
  ChartNoAxesCombined,
  FileBarChart,
  Bell,
  ShieldCheck,
  Info,
  Settings,
  LogOut,
  Menu,
  Columns3,
  List,
  Plus,
  Search,
  PanelLeft,
  PanelTop,
  X,
  Download,
  Clock,
  CheckCircle2,
  TriangleAlert,
  Paperclip,
  LoaderCircle,
  Send,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import DashboardClock from "./components/DashboardClock";
import { invalidateForChange, invalidateTaskData } from "./queryUpdates";
import { useDebouncedValue } from "./useDebouncedValue";
import { Button } from "./components/ui/button";
import {
  api,
  useAuth,
  logout,
  errorText,
  type Task,
  type User,
  type SessionInfo,
} from "./api";
import {
  Brand,
  Language,
  useThemePreference,
  themeOptions,
  ThemeToggle,
} from "./components/Account";
const DashboardCharts = lazy(() => import("./components/DashboardCharts"));
const attachmentTypes = "application/pdf,image/png,image/jpeg";
const attachmentLimitMb =
  import.meta.env.VITE_VERCEL_DEPLOYMENT === "1" ? 4 : 10;
const nav = [
  ["overview", LayoutDashboard],
  ["tasks", ClipboardList],
  ["approvals", CheckCheck],
  ["kpis", ChartNoAxesCombined],
  ["departments", Building2],
  ["employees", Users],
  ["reports", FileBarChart],
  ["notifications", Bell],
  ["audit", ShieldCheck],
  ["settings", Settings],
  ["about", Info],
] as const;

const reportIcons: Record<string, LucideIcon> = {
  ...Object.fromEntries(nav),
  positions: BriefcaseBusiness,
  personal: ContactRound,
};

const taskActionLabels = {
  create: ["newTask", "creatingTask"],
  start: ["start", "startingTask"],
  submit: ["submit", "submittingTask"],
  requestChanges: ["reject", "requestingTaskChanges"],
} as const;

type TaskAction = {
  kind: keyof typeof taskActionLabels;
  taskTitle: string;
  run: () => Promise<void>;
};

function Modal({
  title,
  onClose,
  children,
  className,
}: {
  title: string;
  onClose?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useTranslation();
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }}
      aria-label={title}
      className={className ? `modal ${className}` : "modal"}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        {onClose && (
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t("close")}
          >
            <X size={20} />
          </Button>
        )}
      </div>
      {children}
    </dialog>
  );
}
function Empty() {
  const { t } = useTranslation();
  return (
    <div className="empty">
      <ClipboardList size={32} />
      <h3>{t("empty")}</h3>
      <p>{t("emptyTasks")}</p>
    </div>
  );
}
function Badge({ value }: { value: string }) {
  const { t } = useTranslation();
  return <span className={"badge " + value.toLowerCase()}>{t(value)}</span>;
}
function DepartmentMembers({ departmentId }: { departmentId: string }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const limit = 10;
  const members = useQuery({
    queryKey: ["users", "department", departmentId, page],
    queryFn: async ({ signal }) =>
      (
        await api.get<{ items: User[]; total: number }>("/users", {
          params: { departmentId, page, limit },
          signal,
        })
      ).data,
  });
  return (
    <section className="department-roster">
      <h3>{t("employees")}</h3>
      {members.isPending ? (
        <p role="status">{t("loading")}</p>
      ) : members.isError ? (
        <div role="alert">
          <p>{t("accessError")}</p>
          <Button variant="outline" onClick={() => void members.refetch()}>
            {t("retry")}
          </Button>
        </div>
      ) : (
        <>
          {members.data.items.length ? (
            <ul>
              {members.data.items.map((member) => (
                <li key={member.id}>
                  <div>
                    <strong className="member-name">{member.name}</strong>
                    <span className="member-position">
                      {member.position || t("unassignedPosition")}
                    </span>
                    <small>{member.email}</small>
                  </div>
                  <div className="member-badges">
                    <Badge value={member.role} />
                    <Badge value={member.active ? "enabled" : "disabled"} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t("noVisibleMembers")}</p>
          )}
          {(page > 1 || members.data.total > limit) && (
            <Pagination
              page={page}
              total={members.data.total}
              limit={limit}
              set={setPage}
            />
          )}
        </>
      )}
    </section>
  );
}
function AttachmentPreview({
  file,
  onClose,
}: {
  file: NonNullable<Task["attachments"]>[number];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    let url = "";
    api
      .get<Blob>("/attachments/" + file.id, {
        responseType: "blob",
        signal: request.signal,
      })
      .then(({ data }) => {
        if (request.signal.aborted) return;
        if (
          data.type !== file.mime ||
          !attachmentTypes.split(",").includes(data.type)
        ) {
          setFailed(true);
          return;
        }
        url = URL.createObjectURL(data);
        setSrc(url);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.id, file.mime]);
  return (
    <Modal title={file.name} onClose={onClose}>
      {failed ? (
        <p className="error" role="alert">
          {t("filePreviewError")}
        </p>
      ) : !src ? (
        <p role="status">{t("loading")}</p>
      ) : file.mime === "application/pdf" ? (
        <iframe className="file-preview-pdf" src={src} title={file.name} />
      ) : (
        <img
          className="file-preview-image"
          src={src}
          alt={file.name}
          onError={() => setFailed(true)}
        />
      )}
    </Modal>
  );
}
function TaskAttachments({
  files,
  download,
}: {
  files: Task["attachments"];
  download: (url: string, name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<
    NonNullable<Task["attachments"]>[number] | null
  >(null);
  return (
    <>
      {files?.map((file) => (
        <div className="attachment" key={file.id}>
          <Paperclip size={16} aria-hidden="true" />
          <span>{file.name}</span>
          <Button size="sm" variant="outline" onClick={() => setPreview(file)}>
            {t("previewFile")}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("download") + " " + file.name}
            title={t("download")}
            onClick={() => download("/attachments/" + file.id, file.name)}
          >
            <Download size={16} />
          </Button>
        </div>
      ))}
      {preview && (
        <AttachmentPreview
          key={preview.id}
          file={preview}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
function TaskColumn({
  status,
  period,
  overdue,
  search,
  sort,
  onSelect,
}: {
  status: string;
  period: string;
  overdue: boolean;
  search: string;
  sort: string;
  onSelect: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(1);
  const limit = 10;
  const query = useQuery<{ items: Task[]; total: number }>({
    queryKey: ["task-board", status, period, overdue, search, sort, page],
    refetchInterval: period === "week" ? 60000 : false,
    queryFn: async ({ signal }) =>
      (
        await api.get("/tasks", {
          signal,
          params: {
            status,
            period,
            overdue: overdue ? 1 : undefined,
            search,
            sort,
            page,
            limit,
          },
        })
      ).data,
  });
  const total = query.data?.total ?? 0;
  useEffect(() => {
    if (query.data && page > Math.max(1, Math.ceil(total / limit)))
      setPage(Math.max(1, Math.ceil(total / limit)));
  }, [page, total, query.data]);
  return (
    <section className="task-column">
      <h3>
        <Badge value={status} />
        <span>{query.data && total}</span>
      </h3>
      {query.isLoading && <p>{t("loading")}</p>}
      {query.isError && (
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>
          {t("retry")}
        </Button>
      )}
      {query.data?.items.length === 0 && <p>{t("noTasksInStage")}</p>}
      {query.data?.items.map((task) => (
        <button
          className="board-task"
          key={task.id}
          onClick={() => onSelect(task.id)}
        >
          <strong>{task.title}</strong>
          <small>
            {task.assignee.name} · {task.department.name}
          </small>
          <small>
            {t("assignedByName", { name: task.creator?.name ?? "—" })}
          </small>
          <span>
            <Badge value={task.priority} />
            <time dateTime={task.dueAt}>
              {new Date(task.dueAt).toLocaleDateString(
                i18n.language === "km" ? "km-KH" : "en-GB",
                { day: "numeric", month: "short" },
              )}
            </time>
          </span>
        </button>
      ))}
      {total > limit && (
        <Pagination page={page} total={total} limit={limit} set={setPage} />
      )}
    </section>
  );
}
function TaskTable({
  tasks,
  onSelect,
}: {
  tasks: Task[];
  onSelect: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  if (!tasks.length) return <Empty />;
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {[
              "task",
              "assignee",
              "assignedBy",
              "status",
              "due",
              "priority",
            ].map((s) => (
              <th key={s}>{t(s)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {tasks.map((task) => (
            <tr
              key={task.id}
              className="clickable-task"
              onClick={() => onSelect(task.id)}
            >
              <td>
                <button className="task-link" onClick={() => onSelect(task.id)}>
                  {task.title}
                </button>
                <small>{task.department.name}</small>
              </td>
              <td>
                <span className="person">
                  <span className="avatar">
                    {task.assignee.name.slice(0, 1)}
                  </span>
                  {task.assignee.name}
                </span>
              </td>
              <td>{task.creator?.name ?? "—"}</td>
              <td>
                <Badge value={task.status} />
              </td>
              <td
                className={
                  new Date(task.dueAt) < new Date() &&
                  task.status !== "COMPLETED"
                    ? "late"
                    : ""
                }
              >
                {new Date(task.dueAt).toLocaleDateString(
                  i18n.language === "km" ? "km-KH" : "en-GB",
                  { day: "numeric", month: "short", year: "numeric" },
                )}
              </td>
              <td>
                <Badge value={task.priority} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Pagination({
  page,
  total,
  limit,
  set,
}: {
  page: number;
  total: number;
  limit: number;
  set: (v: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="pagination">
      <span>
        {t("page")} {page} {t("of")} {Math.max(1, Math.ceil(total / limit))} ·{" "}
        {total}
      </span>
      <div>
        <Button
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => set(page - 1)}
          aria-label={t("previous")}
        >
          <ChevronLeft size={16} />
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={page * limit >= total}
          onClick={() => set(page + 1)}
          aria-label={t("next")}
        >
          <ChevronRight size={16} />
        </Button>
      </div>
    </div>
  );
}
export default function App() {
  const user = useAuth((state) => state.user);
  if (!user) return null;
  return user.mustChangePassword ? (
    <FirstPassword />
  ) : (
    <Workspace
      key={JSON.stringify([user.id, user.modules, user.modifyModules])}
    />
  );
}
function SessionSettings() {
  const { t } = useTranslation();
  const session = useAuth((state) => state.session);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return (
    <fieldset className="settings-choice" disabled={saving}>
      <legend>{t("autoLogout")}</legend>
      <p>{t("autoLogoutHelp")}</p>
      <div>
        {([1, 3, 5] as const).map((minutes) => (
          <button
            type="button"
            key={minutes}
            aria-pressed={session?.idleTimeoutMinutes === minutes}
            onClick={async () => {
              setSaving(true);
              setError("");
              try {
                const { data } = await api.patch<{
                  user: User;
                  session: SessionInfo;
                }>("/auth/session", { idleTimeoutMinutes: minutes });
                if (useAuth.getState().session?.id !== data.session.id) return;
                useAuth.setState({ user: data.user, session: data.session });
                if (typeof BroadcastChannel !== "undefined") {
                  const channel = new BroadcastChannel("bgroceries-session");
                  channel.postMessage({
                    type: "session",
                    session: data.session,
                  });
                  channel.close();
                }
              } catch (err) {
                setError(errorText(err));
              } finally {
                setSaving(false);
              }
            }}
          >
            <Clock size={22} />
            {t("idleMinutes", { count: minutes })}
            {session?.idleTimeoutMinutes === minutes && (
              <CheckCircle2 size={16} />
            )}
          </button>
        ))}
      </div>
      {saving && <p role="status">{t("savingSession")}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
function ChangePasswordForm() {
  const { t } = useTranslation();
  const client = useQueryClient();
  return (
    <DataForm
      fields={["currentPassword", "newPassword", "confirmPassword"].map(
        (name) => ({ name, label: name, type: "password", required: true }),
      )}
      onSave={async (data) => {
        if (data.newPassword !== data.confirmPassword)
          throw new Error(t("mismatch"));
        await api.post("/auth/password", data);
        client.clear();
        useAuth.getState().set(null, null);
      }}
      submit="changePassword"
    />
  );
}
function FirstPassword() {
  const theme = useThemePreference();
  const { t } = useTranslation();
  return (
    <main className="password-screen">
      <section className="panel">
        <Brand />
        <div className="password-controls">
          <ThemeToggle {...theme} />
          <Language />
        </div>
        <h1>{t("changePassword")}</h1>
        <p>{t("firstPassword")}</p>
        <ChangePasswordForm />
        <Button
          variant="ghost"
          onClick={async () => {
            await logout();
          }}
        >
          {t("signOut")}
        </Button>
      </section>
    </main>
  );
}
function RoleEditor() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const roles = useQuery<
    {
      role: string;
      available: string[];
      editable: string[];
      modules: string[];
      modifyModules: string[];
    }[]
  >({
    queryKey: ["roles"],
    queryFn: async () => (await api.get("/roles")).data,
  });
  const [role, setRole] = useState("EMPLOYEE");
  const [draft, setDraft] = useState<{
    modules: string[];
    modifyModules: string[];
  } | null>(null);
  const row = roles.data?.find((r) => r.role === role);
  const selected = draft ?? row;
  const save = useMutation({
    mutationFn: () => api.put("/roles/" + role, draft),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["roles"] });
      setDraft(null);
    },
  });
  return (
    <section className="role-editor">
      <label>
        {t("role")}{" "}
        <select
          disabled={save.isPending}
          value={role}
          onChange={(e) => {
            setRole(e.target.value);
            setDraft(null);
            save.reset();
          }}
        >
          {["EMPLOYEE", "MANAGER", "DIRECTOR", "ADMIN"].map((r) => (
            <option key={r} value={r}>
              {t(r)}
            </option>
          ))}
        </select>
      </label>
      {row && selected && (
        <fieldset disabled={role === "ADMIN" || save.isPending}>
          <legend>
            {t("modules")} · {selected.modules.length} / {row.available.length}
          </legend>
          {row.available.map((m) => (
            <label key={m}>
              <span>{t(m)}</span>
              <select
                aria-label={t(m)}
                value={
                  selected.modifyModules.includes(m)
                    ? "modify"
                    : selected.modules.includes(m)
                      ? "view"
                      : "hidden"
                }
                onChange={(e) => {
                  const level = e.target.value;
                  setDraft({
                    modules: row.available.filter((key) =>
                      key === m
                        ? level !== "hidden"
                        : selected.modules.includes(key),
                    ),
                    modifyModules: row.editable.filter((key) =>
                      key === m
                        ? level === "modify"
                        : selected.modifyModules.includes(key),
                    ),
                  });
                  save.reset();
                }}
              >
                <option value="hidden">{t("hiddenAccess")}</option>
                <option value="view">{t("viewAccess")}</option>
                {row.editable.includes(m) && (
                  <option value="modify">{t("modifyAccess")}</option>
                )}
              </select>
            </label>
          ))}
        </fieldset>
      )}
      {roles.isError && <p role="alert">{errorText(roles.error)}</p>}
      {save.isError && <p role="alert">{errorText(save.error)}</p>}
      {save.isSuccess && <p role="status">{t("createSuccess")}</p>}
      {role !== "ADMIN" && (
        <Button
          disabled={!draft || save.isPending}
          onClick={() => save.mutate()}
        >
          {t("save")}
        </Button>
      )}
    </section>
  );
}
type PerformanceRow = {
  position: string | null;
  headcount?: number;
  total: number;
  completed: number;
  inReview: number;
  overdue: number;
  onTimeRate: number;
  weightedScore: number;
};
function PositionPerformance({
  data,
  name,
}: {
  data: { personal: PerformanceRow; positions: PerformanceRow[] };
  name: string;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"positions" | "personal">("positions");
  const keys = [
    "total",
    "completed",
    "inReview",
    "overdue",
    "onTimeRate",
    "weightedScore",
  ] as const;
  return (
    <section className="panel position-performance">
      <div className="panel-heading">
        <h2>{t(mode)}</h2>
        <div className="status-pills">
          {(["positions", "personal"] as const).map((k) => (
            <button
              key={k}
              aria-pressed={mode === k}
              onClick={() => setMode(k)}
            >
              {t(k)}
            </button>
          ))}
        </div>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {mode === "personal" && <th>{t("name")}</th>}
              <th>{t("position")}</th>
              {mode === "positions" && <th>{t("employees")}</th>}
              {keys.map((k) => (
                <th key={k}>{t(k === "total" ? "totalTasks" : k)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(mode === "personal" ? [data.personal] : data.positions).map(
              (row) => (
                <tr key={row.position ?? ""}>
                  {mode === "personal" && (
                    <td>
                      <strong>{name}</strong>
                    </td>
                  )}
                  <td>{row.position || t("unassignedPosition")}</td>
                  {mode === "positions" && <td>{row.headcount}</td>}
                  {keys.map((k) => (
                    <td key={k}>
                      {row[k]}
                      {k === "onTimeRate" || k === "weightedScore" ? "%" : ""}
                    </td>
                  ))}
                </tr>
              ),
            )}
          </tbody>
        </table>
        {mode === "positions" && !data.positions.length && <Empty />}
      </div>
    </section>
  );
}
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
function ReportExplorer({
  sources,
  download,
}: {
  sources: string[];
  download: (url: string, name: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [selection, setSelection] = useState(sources[0] ?? "");
  const source = sources.includes(selection) ? selection : (sources[0] ?? "");
  const [layout, setLayout] = useState<"table" | "cards">("table");
  const [page, setPage] = useState(1);
  const limit = 20;
  const report = useQuery<ReportPreview>({
    enabled: !!source,
    queryKey: ["report-preview", source, page],
    queryFn: async ({ signal }) =>
      (
        await api.get("/reports/preview", {
          params: { module: source, page, limit },
          signal,
        })
      ).data,
  });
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
      <div className="report-modules" role="group" aria-label={t("modules")}>
        {sources.map((module) => {
          const Icon = reportIcons[module];
          return (
            <Button
              key={module}
              variant={source === module ? "default" : "outline"}
              aria-pressed={source === module}
              onClick={() => {
                setSelection(module);
                setPage(1);
                setLayout("table");
              }}
            >
              <Icon size={17} aria-hidden="true" className="shrink-0" />
              <span>{t(module)}</span>
            </Button>
          );
        })}
      </div>
      <div className="report-controls">
        {source && <h2>{t("moduleReport", { module: t(source) })}</h2>}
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
                  `/reports/${format}?module=${source}`,
                  `bgroceries-${source}.${format}`,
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
function Workspace() {
  const theme = useThemePreference();
  const [taskLayout, setTaskLayout] = useState(() =>
    localStorage.getItem("kpi-task-layout") === "board" ? "board" : "table",
  );
  const { t, i18n } = useTranslation();
  const user = useAuth((s) => s.user)!;
  const token = useAuth((s) => s.token);
  const client = useQueryClient();
  const [view, setView] = useState(user.modules?.[0] ?? "settings");
  const [sidebar, setSidebar] = useState(
    () => localStorage.getItem("kpi-navigation") !== "top",
  );
  const [compact, setCompact] = useState(() => window.innerWidth <= 1024);
  const [mobile, setMobile] = useState(() => window.innerWidth <= 768);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const small = matchMedia("(max-width:768px)");
    const tablet = matchMedia("(max-width:1024px)");
    const resize = () => {
      setMobile(small.matches);
      setCompact(tablet.matches);
      setMenuOpen(false);
    };
    small.addEventListener("change", resize);
    tablet.addEventListener("change", resize);
    return () => {
      small.removeEventListener("change", resize);
      tablet.removeEventListener("change", resize);
    };
  }, []);
  const [modal, setModal] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [taskAction, setTaskAction] = useState<TaskAction | null>(null);
  const [taskActionPending, setTaskActionPending] = useState(false);
  const [taskActionError, setTaskActionError] = useState("");
  const referenceInput = useRef<HTMLInputElement>(null);
  const boardActive = view === "tasks" && taskLayout === "board";
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search);
  const [status, setStatus] = useState("");
  const [period, setPeriod] = useState("week");
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [sort, setSort] = useState("dueAt");
  const [toast, setToast] = useState("");
  const [review, setReview] = useState("");
  const [editMember, setEditMember] = useState<User | null>(null);
  const [resetMember, setResetMember] = useState<User | null>(null);
  const [resetPending, setResetPending] = useState(false);
  const can = (key: string) =>
    key === "settings" || !!user.modules?.includes(key);
  const canModify = (key: string) => !!user.modifyModules?.includes(key);
  const [credential, setCredential] = useState<{
    email: string;
    temporaryPassword: string;
  } | null>(null);
  const sources = [
    ...[
      "overview",
      "tasks",
      "approvals",
      "kpis",
      "departments",
      "employees",
      "notifications",
      "audit",
    ].filter(can),
    ...(can("kpis") ? ["positions", "personal"] : []),
  ];
  const manager = user.role !== "EMPLOYEE";
  const admin = user.role === "ADMIN";
  const executive = ["ADMIN", "DIRECTOR"].includes(user.role);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  const go = (next: string) => {
    setView(can(next) ? next : (user.modules?.[0] ?? "settings"));
    setPage(1);
    setSearch("");
    setStatus("");
    setPeriod("week");
  };
  useEffect(() => {
    if (
      import.meta.env.VITE_VERCEL_DEPLOYMENT === "1" ||
      !token ||
      !can("notifications")
    )
      return;
    const socket = io(import.meta.env.VITE_BACKEND_ORIGIN, { auth: { token } });
    socket.on("notification", (notice: { message?: string }) => {
      void invalidateTaskData(client);
      setToast(notice.message || t("notification"));
    });
    return () => {
      socket.disconnect();
    };
  }, [token, client, t]);
  const stats = useQuery({
    queryKey: ["stats"],
    enabled: ["overview", "kpis"].includes(view),
    queryFn: async () =>
      (await api.get(view === "kpis" ? "/kpis" : "/dashboards")).data,
    refetchInterval: 60000,
  });
  const departments = useQuery<
    {
      id: string;
      name: string;
      performance: Record<string, number>;
      _count: { users: number; tasks: number };
      activeMembers: number;
    }[]
  >({
    queryKey: ["departments"],
    enabled: view === "departments" || (view === "employees" && admin),
    queryFn: async () => (await api.get("/departments")).data,
  });
  const department = departments.data?.find((d) => d.id === departmentId);
  const members = useQuery<{ items: User[]; total: number }>({
    enabled: view === "employees",
    queryKey: ["users", view === "employees" ? page : 1],
    queryFn: async () =>
      (
        await api.get("/users", {
          params: {
            limit: view === "employees" ? 20 : 100,
            page: view === "employees" ? page : 1,
          },
        })
      ).data,
  });
  const assignment = useQuery<
    { id: string; name: string; users: { id: string; name: string }[] }[]
  >({
    queryKey: ["assignment"],
    enabled: modal === "task",
    queryFn: async () => (await api.get("/assignment")).data,
  });
  const tasks = useQuery<{ items: Task[]; total: number }>({
    queryKey: [
      "tasks",
      view === "approvals" ? "/approvals" : "/tasks",
      view === "overview" ? 1 : page,
      view === "overview" ? 5 : 20,
      debouncedSearch,
      status,
      sort,
      view === "tasks" ? period : "all",
    ],
    refetchInterval: view === "tasks" && period === "week" ? 60000 : false,
    queryFn: async ({ signal }) =>
      (
        await api.get(view === "approvals" ? "/approvals" : "/tasks", {
          signal,
          params: {
            page: view === "overview" ? 1 : page,
            limit: view === "overview" ? 5 : 20,
            search: debouncedSearch,
            status:
              view === "approvals"
                ? status || "IN_REVIEW"
                : status === "OVERDUE"
                  ? undefined
                  : status || undefined,
            period: view === "tasks" ? period : "all",
            overdue: status === "OVERDUE" ? 1 : undefined,
            sort,
          },
        })
      ).data,
    enabled:
      view === "approvals" ||
      (can("tasks") && !boardActive && ["overview", "tasks"].includes(view)),
  });
  useEffect(() => {
    if (view === "tasks" && !boardActive && tasks.data) {
      const lastPage = Math.max(1, Math.ceil(tasks.data.total / 20));
      if (page > lastPage) setPage(lastPage);
    }
  }, [view, boardActive, tasks.data, page]);
  const notifications = useQuery<{
    items: {
      id: string;
      taskId: string | null;
      message: string;
      createdAt: string;
      read: boolean;
    }[];
    total: number;
    unread: number;
  }>({
    enabled: can("notifications"),
    queryKey: ["notifications", view === "notifications" ? page : 1],
    queryFn: async () =>
      (
        await api.get("/notifications", {
          params: {
            includeCounts: 1,
            limit: 20,
            page: view === "notifications" ? page : 1,
          },
        })
      ).data,
    refetchInterval:
      import.meta.env.VITE_VERCEL_DEPLOYMENT === "1" ? 15000 : 30000,
  });
  const audit = useQuery<any>({
    queryKey: ["audit", page],
    queryFn: async () => (await api.get("/audit", { params: { page } })).data,
    enabled: view === "audit" && executive,
  });
  const detail = useQuery<Task>({
    queryKey: ["task", selected],
    queryFn: async () => (await api.get("/tasks/" + selected)).data,
    enabled: !!selected,
  });
  const mutation = useMutation({
    mutationFn: async ({
      url,
      data,
      method = "post",
    }: {
      url: string;
      data?: unknown;
      method?: string;
    }) => (await api.request({ url, data, method })).data,
    onSuccess: (data, { url }) => {
      if (selected && url === `/tasks/${selected}/status`) {
        const { status, completedAt } = data as Pick<
          Task,
          "status" | "completedAt"
        >;
        client.setQueryData<Task>(["task", selected], (current) =>
          current && { ...current, status, completedAt },
        );
      }
      void invalidateForChange(client, url);
      setToast(t("createSuccess"));
    },
    onError: (e) => setToast(errorText(e)),
  });
  const mutate = async (url: string, data?: unknown, method = "post") => {
    await mutation.mutateAsync({ url, data, method });
  };
  const save = async (url: string, data: unknown) => {
    await mutate(url, data);
    setModal(null);
  };
  const closeTaskAction = () => {
    setTaskAction(null);
    setTaskActionError("");
  };
  const confirmTaskAction = async () => {
    if (!taskAction || taskActionPending) return;
    setTaskActionPending(true);
    setTaskActionError("");
    try {
      await taskAction.run();
      closeTaskAction();
    } catch (error) {
      setTaskActionError(errorText(error));
    } finally {
      setTaskActionPending(false);
    }
  };
  const confirmStatusChange = (
    task: Task,
    kind: Exclude<TaskAction["kind"], "create">,
    status: "IN_PROGRESS" | "IN_REVIEW" | "REJECTED",
  ) => {
    const requestingChanges = status === "REJECTED";
    setTaskAction({
      kind,
      taskTitle: task.title,
      run: async () => {
        await mutate(
          `/tasks/${task.id}/status`,
          requestingChanges ? { status, comment: review } : { status },
          "patch",
        );
        if (requestingChanges) setReview("");
      },
    });
  };
  const download = async (url: string, name: string) => {
    try {
      const r = await api.get(url, { responseType: "blob" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(r.data);
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (e) {
      setToast(errorText(e));
    }
  };
  const subtitle: Partial<Record<string, string>> = {
    approvals: "approvalsSub",
    employees: "teamSub",
    departments: "departmentsSub",
    kpis: "kpisSub",
    reports: "reportsSub",
    notifications: "notificationsSub",
    audit: "auditSub",
    settings: "settingsSub",
  };
  const pageSubtitle = subtitle[view];
  const currentQuery =
    view === "audit"
      ? audit
      : view === "employees"
        ? members
        : view === "departments"
          ? departments
          : view === "notifications"
            ? notifications
            : ["tasks", "approvals"].includes(view)
              ? tasks
              : ["overview", "kpis"].includes(view)
                ? stats
                : undefined;
  const task = detail.data;
  const sideMode = sidebar && !mobile;
  const hasUnread = (notifications.data?.unread ?? 0) > 0;
  const goTo = (key: string) => {
    setMenuOpen(false);
    go(key);
  };
  const links = (side: boolean, collapsed = false) =>
    nav
      .filter(([key]) => can(key))
      .map(([key, Icon]) => (
        <button
          key={key}
          type="button"
          className={
            (side ? "sidebar-nav-btn" : "nav-btn") +
            (key === view ? " active" : "")
          }
          title={t(key)}
          aria-label={t(key)}
          aria-current={view === key ? "page" : undefined}
          onClick={() => goTo(key)}
        >
          <span className="sidebar-nav-ico">
            <Icon size={side ? 20 : 18} />
          </span>
          {!collapsed && <span className="nav-label">{t(key)}</span>}
          {key === "notifications" && hasUnread && (
            <span
              className="unread-marker"
              aria-label={t("unreadNotifications")}
            />
          )}
          {key === "approvals" && stats.data?.inReview > 0 && !collapsed && (
            <span className="nav-count">{stats.data.inReview}</span>
          )}
          {side && key === view && (
            <span className="sidebar-active-indicator" />
          )}
        </button>
      ));
  const logo = (
    <button
      className={sideMode ? "sidebar-brand-card" : "topbar-brand"}
      aria-label={t("overview")}
      onClick={() => goTo("overview")}
    >
      <span className="brand-logo-frame">
        <img
          className="brand-logo-img"
          src="/brand/Logo1.png"
          alt="B’GROCERIES"
        />
      </span>
    </button>
  );
  const profile = (
    <button
      className={sideMode ? "sidebar-user-card" : "user-profile"}
      onClick={() => goTo("settings")}
      title={user.name}
    >
      <span className="user-avatar">{user.name[0]}</span>
      {!(sideMode && compact) && (
        <span className="sidebar-user-info">
          <span className="user-name">{user.name}</span>
          <span className="user-role-badge">{t(user.role)}</span>
        </span>
      )}
      <Settings className="profile-gear" size={16} />
    </button>
  );
  const signOut = (
    <button
      className="sidebar-logout-btn"
      title={t("signOut")}
      aria-label={t("signOut")}
      onClick={async () => {
        try {
          await logout();
        } catch (e) {
          setToast(errorText(e));
        }
      }}
    >
      <LogOut size={16} />
    </button>
  );
  const connection = useQuery({
    queryKey: ["connection", user.id],
    queryFn: async () => {
      const sessionId = useAuth.getState().session?.id;
      const current = (await api.get<User>("/auth/me")).data;
      if (
        useAuth.getState().session?.id === sessionId &&
        useAuth.getState().user?.id === current.id
      )
        useAuth.setState({ user: current });
      return current;
    },
    refetchInterval: 60000,
    retry: false,
  });
  const statusIndicator = (
    <div className="sidebar-status-indicator">
      <span
        className={"status-dot " + (connection.isSuccess ? "online" : "local")}
      />
      {t(
        connection.isSuccess
          ? "online"
          : connection.isLoading
            ? "loading"
            : "offline",
      )}
    </div>
  );
  const selectLayout = (next: boolean) => {
    localStorage.setItem("kpi-navigation", next ? "sidebar" : "top");
    setSidebar(next);
  };
  const clock = (
    <DashboardClock
      isKh={i18n.language === "km"}
      compact={!sideMode || compact}
      className={sideMode ? "sidebar-live-clock" : "header-live-clock"}
    />
  );
  return (
    <div
      className={
        "app-shell store-shell " +
        (sideMode ? "rail-layout " : "") +
        (sideMode && compact ? "rail-compact" : "")
      }
    >
      {sideMode ? (
        <aside className={"app-sidebar" + (compact ? " collapsed" : "")}>
          <div className="sidebar-header">
            {logo}
            <button
              className="sidebar-toggle-btn"
              aria-label={t(compact ? "expand" : "collapse")}
              onClick={() => setCompact(!compact)}
            >
              {compact ? <ChevronRight size={20} /> : <ChevronLeft size={20} />}
            </button>
          </div>
          {!compact && (
            <div className="sidebar-section-heading">{t("workspace")}</div>
          )}
          <nav className="sidebar-nav" aria-label={t("workspace")}>
            {links(true, compact)}
          </nav>
          <div className="sidebar-footer">
            {clock}
            {!compact && statusIndicator}
            {profile}
            <div
              className={"sidebar-controls-row" + (compact ? " column" : "")}
            >
              <ThemeToggle {...theme} />
              {compact ? (
                <button
                  aria-label={t("language")}
                  onClick={() =>
                    i18n.changeLanguage(i18n.language === "en" ? "km" : "en")
                  }
                >
                  {i18n.language === "en" ? "EN" : "ខ្មែរ"}
                </button>
              ) : (
                <Language />
              )}
              {signOut}
            </div>
          </div>
        </aside>
      ) : (
        <header className="topbar">
          <div className="topbar-inner">
            {logo}
            {clock}
            {!mobile && (
              <nav className="topbar-nav" aria-label={t("workspace")}>
                {links(false)}
              </nav>
            )}
            <div className="topbar-right">
              {!mobile && statusIndicator}
              <ThemeToggle {...theme} />
              {!mobile && <Language />}
              {!mobile && profile}
              {!mobile && signOut}
              {mobile && (
                <button
                  aria-label={t("menu")}
                  onClick={() => setMenuOpen(true)}
                >
                  <Menu size={23} />
                </button>
              )}
            </div>
          </div>
        </header>
      )}
      {mobile && menuOpen && (
        <Modal title={t("workspace")} onClose={() => setMenuOpen(false)}>
          <nav className="sidebar-nav">{links(true)}</nav>
          <div className="sidebar-controls-row">
            <Language />
            {profile}
            {signOut}
          </div>
        </Modal>
      )}
      <div className="main-area">
        <main>
          <header className="page-heading">
            <div className="heading-copy">
              <h1>{t(view)}</h1>
              {pageSubtitle && <p>{t(pageSubtitle)}</p>}
            </div>
            {manager &&
              canModify("tasks") &&
              ["overview", "tasks", "approvals"].includes(view) && (
                <Button onClick={() => setModal("task")}>
                  <Plus size={17} />
                  {t("newTask")}
                </Button>
              )}
            {view === "departments" &&
              executive &&
              canModify("departments") && (
                <Button onClick={() => setModal("department")}>
                  <Plus size={17} />
                  {t("addDepartment")}
                </Button>
              )}
            {view === "employees" && admin && (
              <Button onClick={() => setModal("user")}>
                <Plus size={17} />
                {t("addEmployee")}
              </Button>
            )}
          </header>
          {currentQuery?.isError ? (
            <div className="error-state">
              <TriangleAlert />
              <p>{t("accessError")}</p>
              <Button onClick={() => currentQuery.refetch()}>
                {t("retry")}
              </Button>
            </div>
          ) : currentQuery?.isLoading ? (
            <div className="loading">
              <LoaderCircle className="spin" />
              {t("loading")}
            </div>
          ) : (
            <>
              {["overview", "kpis"].includes(view) && (
                <div
                  className={
                    view === "kpis" ? "performance-layout" : "overview-layout"
                  }
                >
                  {view === "kpis" && stats.data && (
                    <PositionPerformance data={stats.data} name={user.name} />
                  )}
                  <div className="stats-grid">
                    {(
                      [
                        ["totalTasks", "total", ClipboardList, "sage"],
                        ["completed", "completed", CheckCircle2, "green"],
                        ["inReview", "inReview", Clock, "amber"],
                        ["overdue", "overdue", TriangleAlert, "rose"],
                      ] as const
                    ).map(([label, key, Icon, color]) => (
                      <article className="stat-card" key={key}>
                        {view === "overview" && can("tasks") && (
                          <button
                            className="card-action"
                            aria-label={t(label) + " · " + t("tasks")}
                            onClick={() => {
                              go("tasks");
                              setPeriod("all");
                              setStatus(
                                (
                                  {
                                    total: "",
                                    completed: "COMPLETED",
                                    inReview: "IN_REVIEW",
                                    overdue: "OVERDUE",
                                  } as const
                                )[key],
                              );
                            }}
                          />
                        )}
                        <div>
                          <span>{t(label)}</span>
                          <span className={"stat-icon " + color}>
                            <Icon size={20} />
                          </span>
                        </div>
                        <strong>{stats.data?.[key] ?? 0}</strong>
                        <small>
                          {key === "completed"
                            ? stats.data?.completionRate +
                              "% " +
                              t("completionRate")
                            : t("scope")}
                        </small>
                      </article>
                    ))}
                  </div>
                  <Suspense
                    fallback={
                      <div className="charts-grid" aria-busy="true">
                        <div className="panel chart" />
                        <div className="panel chart" />
                      </div>
                    }
                  >
                    {stats.data && <DashboardCharts data={stats.data} />}
                  </Suspense>
                  {view === "kpis" && (
                    <section className="panel">
                      <div className="panel-heading">
                        <h2>{t("employees")}</h2>
                      </div>
                      <div className="table-scroll">
                        <table>
                          <thead>
                            <tr>
                              {[
                                "name",
                                "position",
                                "totalTasks",
                                "completed",
                                "overdue",
                                "onTimeRate",
                                "weightedScore",
                              ].map((k) => (
                                <th key={k}>{t(k)}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {stats.data?.members?.map(
                              (m: {
                                id: string;
                                name: string;
                                position: string | null;
                                total: number;
                                completed: number;
                                overdue: number;
                                onTimeRate: number;
                                weightedScore: number;
                              }) => (
                                <tr key={m.id}>
                                  <td>{m.name}</td>
                                  <td>
                                    {m.position || t("unassignedPosition")}
                                  </td>
                                  <td>{m.total}</td>
                                  <td>{m.completed}</td>
                                  <td>{m.overdue}</td>
                                  <td>{m.onTimeRate}%</td>
                                  <td>{m.weightedScore}%</td>
                                </tr>
                              ),
                            )}
                          </tbody>
                        </table>
                        {!stats.data?.members?.length && <Empty />}
                      </div>
                    </section>
                  )}
                  {view === "kpis" && (
                    <div className="kpi-grid">
                      {[
                        ["completionRate", "completionFormula"],
                        ["onTimeRate", "onTimeFormula"],
                        ["weightedScore", "weightedFormula"],
                      ].map(([key, formula]) => (
                        <section className="panel kpi-card" key={key}>
                          <span>{t(key)}</span>
                          <strong>{stats.data?.[key] ?? 0}%</strong>
                          <progress max="100" value={stats.data?.[key] ?? 0} />
                          <p>{t(formula)}</p>
                        </section>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {view === "overview" && can("tasks") && (
                <section className="panel task-panel">
                  <div className="panel-heading">
                    <h2>{t("recentTasks")}</h2>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => go("tasks")}
                    >
                      {t("viewAll")}
                    </Button>
                  </div>
                  <TaskTable
                    tasks={tasks.data?.items ?? []}
                    onSelect={setSelected}
                  />
                </section>
              )}
              {["tasks", "approvals"].includes(view) && (
                <section className="panel task-panel">
                  {!boardActive && (
                    <div className="status-pills">
                      {(view === "approvals"
                        ? ["IN_REVIEW", "COMPLETED", "REJECTED"]
                        : ["", "IN_REVIEW", "COMPLETED", "REJECTED"]
                      ).map((k) => (
                        <button
                          key={k}
                          aria-pressed={
                            (status ||
                              (view === "approvals" ? "IN_REVIEW" : "")) === k
                          }
                          onClick={() => {
                            setStatus(k);
                            setPage(1);
                          }}
                        >
                          {t(k || "allStatuses")}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="filters">
                    <label className="search">
                      <Search size={18} />
                      <input
                        aria-label={t("search")}
                        placeholder={t("search")}
                        value={search}
                        onChange={(e) => {
                          setSearch(e.target.value);
                          setPage(1);
                        }}
                      />
                    </label>
                    {view === "tasks" && (
                      <select
                        aria-label={t("taskPeriod")}
                        value={period}
                        onChange={(e) => {
                          setPeriod(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="week">{t("thisWeek")}</option>
                        <option value="all">{t("allTime")}</option>
                      </select>
                    )}
                    {view === "tasks" && (
                      <select
                        aria-label={t("status")}
                        value={status}
                        onChange={(e) => {
                          setStatus(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">{t("allStatuses")}</option>
                        {[
                          "TODO",
                          "IN_PROGRESS",
                          "IN_REVIEW",
                          "COMPLETED",
                          "REJECTED",
                          "OVERDUE",
                        ].map((s) => (
                          <option key={s} value={s}>
                            {t(s === "OVERDUE" ? "overdue" : s)}
                          </option>
                        ))}
                      </select>
                    )}
                    <select
                      aria-label={t("due")}
                      value={sort}
                      onChange={(e) => {
                        setSort(e.target.value);
                        setPage(1);
                      }}
                    >
                      {["dueAt", "title", "createdAt"].map((s, i) => (
                        <option key={s} value={s}>
                          {t(["due", "title", "history"][i])}
                        </option>
                      ))}
                    </select>
                    {view === "tasks" && (
                      <div
                        className="task-layout"
                        role="group"
                        aria-label={t("taskView")}
                      >
                        {[
                          { key: "table", icon: List },
                          { key: "board", icon: Columns3 },
                        ].map(({ key, icon: Icon }) => (
                          <button
                            key={key}
                            aria-pressed={taskLayout === key}
                            onClick={() => {
                              setTaskLayout(key);
                              localStorage.setItem("kpi-task-layout", key);
                              setPage(1);
                            }}
                          >
                            <Icon size={16} />
                            {t(key === "table" ? "tableView" : "boardView")}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {boardActive ? (
                    <div className="task-board">
                      {[
                        "TODO",
                        "IN_PROGRESS",
                        "IN_REVIEW",
                        "COMPLETED",
                        "REJECTED",
                      ]
                        .filter(
                          (column) =>
                            !status ||
                            status === column ||
                            (status === "OVERDUE" && column !== "COMPLETED"),
                        )
                        .map((column) => (
                          <TaskColumn
                            key={JSON.stringify([
                              column,
                              debouncedSearch,
                              sort,
                              period,
                              status,
                            ])}
                            period={period}
                            overdue={status === "OVERDUE"}
                            status={column}
                            search={debouncedSearch}
                            sort={sort}
                            onSelect={setSelected}
                          />
                        ))}
                    </div>
                  ) : (
                    <>
                      <TaskTable
                        tasks={tasks.data?.items ?? []}
                        onSelect={setSelected}
                      />
                      <Pagination
                        page={page}
                        total={tasks.data?.total ?? 0}
                        limit={20}
                        set={setPage}
                      />
                    </>
                  )}
                </section>
              )}
              {view === "departments" && (
                <div className="department-grid">
                  {departments.data?.length ? (
                    departments.data.map((d) => (
                      <section className="panel department-card" key={d.id}>
                        <button
                          className="card-action"
                          aria-label={d.name + " · " + t("employees")}
                          onClick={() => setDepartmentId(d.id)}
                        />
                        <div className="department-icon">
                          <Building2 size={24} />
                        </div>
                        <h2>{d.name}</h2>
                        <dl className="department-metrics">
                          {[
                            "completed",
                            "inReview",
                            "overdue",
                            "weightedScore",
                          ].map((k) => (
                            <div key={k}>
                              <dt>{t(k)}</dt>
                              <dd>
                                {d.performance[k]}
                                {k === "weightedScore" ? "%" : ""}
                              </dd>
                            </div>
                          ))}
                        </dl>
                        <div>
                          <span>
                            <Users size={16} />
                            {d._count.users} {t("employees")}
                          </span>
                          <span>
                            <ClipboardList size={16} />
                            {d._count.tasks} {t("tasks")}
                          </span>
                        </div>
                      </section>
                    ))
                  ) : (
                    <Empty />
                  )}
                </div>
              )}
              {view === "employees" && (
                <section className="panel">
                  {admin && (
                    <div className="panel-heading">
                      <Button
                        variant="outline"
                        onClick={() => setModal("roles")}
                      >
                        {t("roles")}
                      </Button>
                    </div>
                  )}
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          {["name", "department", "role", "status"].map((k) => (
                            <th key={k}>{t(k)}</th>
                          ))}
                          {canModify("employees") && <th />}
                        </tr>
                      </thead>
                      <tbody>
                        {members.data?.items.map((u) => (
                          <tr key={u.id}>
                            <td>
                              <span className="person">
                                <span className="avatar">{u.name[0]}</span>
                                <span>
                                  <strong className="member-name">
                                    {u.name}
                                  </strong>
                                  <span className="member-position">
                                    {u.position || t("unassignedPosition")}
                                  </span>
                                  <small>{u.email}</small>
                                </span>
                              </span>
                            </td>
                            <td>{u.department?.name ?? t("noDepartment")}</td>
                            <td>
                              <Badge value={u.role} />
                            </td>
                            <td>
                              {admin &&
                              canModify("employees") &&
                              u.id !== user.id ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  title={t(u.active ? "disable" : "enable")}
                                  aria-label={
                                    t(u.active ? "disable" : "enable") +
                                    " · " +
                                    u.name
                                  }
                                  disabled={mutation.isPending}
                                  onClick={() =>
                                    mutate(
                                      "/users/" + u.id,
                                      { active: !u.active },
                                      "patch",
                                    ).catch(() => {})
                                  }
                                >
                                  <Badge
                                    value={u.active ? "enabled" : "disabled"}
                                  />
                                </Button>
                              ) : (
                                <Badge
                                  value={u.active ? "enabled" : "disabled"}
                                />
                              )}
                            </td>
                            {canModify("employees") && (
                              <td>
                                {(u.id === user.id || !admin) && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setEditMember(u)}
                                  >
                                    {t("position")}
                                  </Button>
                                )}
                                {admin && u.id !== user.id && (
                                  <>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setEditMember(u)}
                                    >
                                      {t("editMember")}
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => setResetMember(u)}
                                    >
                                      {t("resetPassword")}
                                    </Button>
                                  </>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination
                    page={page}
                    total={members.data?.total ?? 0}
                    limit={20}
                    set={setPage}
                  />
                </section>
              )}
              {view === "reports" && (
                <ReportExplorer sources={sources} download={download} />
              )}
              {view === "notifications" && (
                <section className="panel notification-list">
                  <div className="panel-heading notification-toolbar">
                    <span>
                      {t("unread")}: {notifications.data?.unread ?? 0}
                    </span>
                    {canModify("notifications") && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!hasUnread || mutation.isPending}
                        onClick={() =>
                          mutate("/notifications/read-all", {}, "patch").catch(
                            () => {},
                          )
                        }
                      >
                        <CheckCheck size={16} /> {t("markAllRead")}
                      </Button>
                    )}
                  </div>
                  {notifications.data?.items.length ? (
                    notifications.data.items.map((n) => {
                      const markRead = () =>
                        mutate(
                          "/notifications/" + n.id + "/read",
                          {},
                          "patch",
                        ).catch(() => {});
                      return (
                        <article key={n.id} className={n.read ? "" : "unread"}>
                          <span className="stat-icon sage">
                            <Bell size={20} />
                          </span>
                          {n.taskId ? (
                            <button
                              type="button"
                              className="notification-link"
                              onClick={() => {
                                setSelected(n.taskId);
                                if (!n.read && canModify("notifications"))
                                  void markRead();
                              }}
                            >
                              <span>{n.message}</span>
                              <small>
                                {new Date(n.createdAt).toLocaleString()} ·{" "}
                                {t("viewTask")}
                              </small>
                            </button>
                          ) : (
                            <div>
                              <p>{n.message}</p>
                              <small>
                                {new Date(n.createdAt).toLocaleString()}
                              </small>
                            </div>
                          )}
                          {!n.read && canModify("notifications") && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={markRead}
                            >
                              {t("markRead")}
                            </Button>
                          )}
                        </article>
                      );
                    })
                  ) : (
                    <p className="notification-empty">{t("noNotifications")}</p>
                  )}
                  {(notifications.data?.total ?? 0) > 20 && (
                    <Pagination
                      page={page}
                      total={notifications.data?.total ?? 0}
                      limit={20}
                      set={setPage}
                    />
                  )}
                </section>
              )}
              {view === "audit" && (
                <section className="panel">
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>{t("name")}</th>
                          <th>{t("history")}</th>
                          <th>{t("due")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {audit.data?.items?.map((a: any) => (
                          <tr key={a.id}>
                            <td>{a.actor.name}</td>
                            <td>
                              {a.action}
                              <small>{a.entityId}</small>
                            </td>
                            <td>{new Date(a.createdAt).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination
                    page={page}
                    total={audit.data?.total ?? 0}
                    limit={20}
                    set={setPage}
                  />
                </section>
              )}
              {view === "about" && (
                <section className="panel about-panel">
                  <p className="about-purpose">{t("aboutPurpose")}</p>
                  <p>{t("aboutVersion", { version: "0.6" })}</p>
                  <p lang="en">Made By IT Deverloper Thoeun SokHeng</p>
                  <p lang="en">Powered By Neang MengChheang</p>
                  <Button asChild>
                    <a
                      href="https://t.me/+zTqSeiGIY2JjNjdl"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Send size={16} aria-hidden="true" />
                      {t("telegramGroupAlerts")}
                    </a>
                  </Button>
                </section>
              )}
              {view === "settings" && (
                <section className="panel settings-panel">
                  <h2>{t("profile")}</h2>
                  <p>
                    {user.name} · {user.email}
                  </p>
                  <Badge value={user.role} />
                  <SessionSettings />
                  <fieldset className="settings-choice">
                    <legend>{t("navigationLayout")}</legend>
                    <div>
                      {[
                        { key: "sidebarOption", icon: PanelLeft, value: true },
                        { key: "headerOption", icon: PanelTop, value: false },
                      ].map(({ key, icon: Icon, value }) => (
                        <button
                          key={key}
                          aria-pressed={sidebar === value}
                          onClick={() => selectLayout(value)}
                        >
                          <Icon size={22} />
                          {t(key)}
                          {sidebar === value && <CheckCircle2 size={16} />}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="settings-choice">
                    <legend>{t("appearance")}</legend>
                    <div>
                      {themeOptions.map((option) => (
                        <button
                          key={option.id}
                          aria-pressed={theme.choice.id === option.id}
                          onClick={() => theme.setChoice(option)}
                        >
                          <span className="theme-swatch" data-palette={option.id} aria-hidden="true" />
                          {t(option.id + "Option")}
                          {theme.choice.id === option.id && <CheckCircle2 size={16} />}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <h2>{t("changePassword")}</h2>
                  <ChangePasswordForm />
                </section>
              )}
            </>
          )}
          <footer>
            B’GROCERIES <span>·</span> {t("brandCaption")}
          </footer>
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          <Bell size={18} />
          {toast}
          <button aria-label={t("close")} onClick={() => setToast("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {modal === "roles" && (
        <Modal title={t("roles")} onClose={() => setModal(null)}>
          <RoleEditor />
        </Modal>
      )}
      {resetMember && (
        <Modal
          title={t("resetPassword") + " · " + resetMember.name}
          onClose={resetPending ? undefined : () => setResetMember(null)}
        >
          <DataForm
            fields={[]}
            submit="resetPassword"
            onSave={async () => {
              setResetPending(true);
              try {
                const response = await api.post<{
                  email: string;
                  temporaryPassword: string;
                }>("/users/" + resetMember.id + "/reset-password");
                setCredential(response.data);
                setResetMember(null);
              } finally {
                setResetPending(false);
              }
            }}
          >
            <p>{t("resetPasswordConfirm", { email: resetMember.email })}</p>
            <Button
              type="button"
              variant="outline"
              disabled={resetPending}
              onClick={() => setResetMember(null)}
            >
              {t("cancel")}
            </Button>
          </DataForm>
        </Modal>
      )}
      {credential && (
        <Modal
          title={t("temporaryPassword")}
          onClose={() => setCredential(null)}
        >
          <div className="credential">
            <p>{t("shareOnce")}</p>
            <strong>{credential.email}</strong>
            <code>{credential.temporaryPassword}</code>
            <Button onClick={() => setCredential(null)}>{t("close")}</Button>
          </div>
        </Modal>
      )}
      {editMember && (
        <Modal
          title={
            editMember.name +
            " · " +
            t(admin && editMember.id !== user.id ? "editMember" : "position")
          }
          onClose={() => setEditMember(null)}
        >
          <DataForm
            fields={
              editMember.id === user.id || !admin
                ? [
                    {
                      name: "position",
                      label: "position",
                      initial: editMember.position ?? "",
                    },
                  ]
                : [
                    {
                      name: "name",
                      label: "name",
                      initial: editMember.name,
                      required: true,
                    },
                    {
                      name: "email",
                      label: "email",
                      type: "email",
                      initial: editMember.email,
                      required: true,
                    },
                    {
                      name: "position",
                      label: "position",
                      initial: editMember.position ?? "",
                    },
                    {
                      name: "role",
                      label: "role",
                      initial: editMember.role,
                      required: true,
                      options: ["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"].map(
                        (v) => ({ value: v, label: t(v) }),
                      ),
                    },
                    {
                      name: "departmentId",
                      label: "department",
                      initial: editMember.departmentId ?? "",
                      options:
                        departments.data?.map((d) => ({
                          value: d.id,
                          label: d.name,
                        })) ??
                        (editMember.departmentId && editMember.department
                          ? [
                              {
                                value: editMember.departmentId,
                                label: editMember.department.name,
                              },
                            ]
                          : []),
                    },
                  ]
            }
            onSave={async (data) => {
              const changes = Object.fromEntries(
                Object.entries(data)
                  .filter(
                    ([key, value]) =>
                      value !== (editMember[key as keyof User] ?? ""),
                  )
                  .map(([key, value]) => [
                    key,
                    key === "departmentId" && value === "" ? null : value,
                  ]),
              );
              if (Object.keys(changes).length)
                await mutate("/users/" + editMember.id, changes, "patch");
              setEditMember(null);
            }}
          />
        </Modal>
      )}
      {department && (
        <Modal
          title={department.name}
          onClose={() => {
            setDepartmentId(null);
            setModal(null);
          }}
        >
          <dl className="department-headcount">
            <div>
              <dt>{t("employees")}</dt>
              <dd>{department._count.users}</dd>
            </div>
            <div>
              <dt>{t("enabled")}</dt>
              <dd>{department.activeMembers}</dd>
            </div>
            <div>
              <dt>{t("disabled")}</dt>
              <dd>{department._count.users - department.activeMembers}</dd>
            </div>
          </dl>
          {can("employees") && (
            <DepartmentMembers
              key={department.id}
              departmentId={department.id}
            />
          )}
          {canModify("departments") &&
            (modal === "rename" ? (
              <DataForm
                fields={[
                  {
                    name: "name",
                    label: "name",
                    required: true,
                    initial: department.name,
                  },
                ]}
                onSave={async (data) => {
                  await mutate("/departments/" + department.id, data, "patch");
                  setModal(null);
                }}
              />
            ) : (
              <Button variant="outline" onClick={() => setModal("rename")}>
                {t("renameDepartment")}
              </Button>
            ))}
        </Modal>
      )}
      {modal === "department" && (
        <Modal title={t("addDepartment")} onClose={() => setModal(null)}>
          <DataForm
            fields={[{ name: "name", label: "name", required: true }]}
            onSave={(data) => save("/departments", data)}
          />
        </Modal>
      )}
      {modal === "user" && (
        <Modal title={t("addEmployee")} onClose={() => setModal(null)}>
          <DataForm
            fields={[
              { name: "position", label: "position" },
              { name: "name", label: "name", required: true },
              { name: "email", label: "email", type: "email", required: true },
              {
                name: "role",
                label: "role",
                initial: "EMPLOYEE",
                required: true,
                options: ["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"].map(
                  (v) => ({ value: v, label: t(v) }),
                ),
              },
              {
                name: "departmentId",
                label: "department",
                required: true,
                options:
                  departments.data?.map((d) => ({
                    value: d.id,
                    label: d.name,
                  })) ?? [],
              },
            ]}
            onSave={async (data) => {
              const created = await api.post("/users", data);
              setCredential(created.data);
              setModal(null);
              await client.invalidateQueries({ queryKey: ["users"] });
            }}
          />
        </Modal>
      )}
      {modal === "task" && (
        <Modal title={t("newTask")} onClose={() => setModal(null)}>
          <DataForm
            submit="newTask"
            fields={[
              { name: "title", label: "title", required: true },
              { name: "description", label: "description", type: "textarea" },
              {
                name: "departmentId",
                label: "department",
                required: true,
                options:
                  assignment.data?.map((d) => ({
                    value: d.id,
                    label: d.name,
                  })) ?? [],
              },
              {
                name: "assigneeId",
                label: "assignee",
                required: true,
                options:
                  assignment.data?.flatMap((d) =>
                    d.users.map((u) => ({
                      value: u.id,
                      label: u.name + " · " + d.name,
                    })),
                  ) ?? [],
              },
              {
                name: "startAt",
                label: "startDate",
                type: "datetime-local",
                required: true,
              },
              {
                name: "dueAt",
                label: "due",
                type: "datetime-local",
                required: true,
              },
              {
                name: "priority",
                label: "priority",
                required: true,
                options: ["LOW", "MEDIUM", "HIGH", "URGENT"].map((v) => ({
                  value: v,
                  label: t(v),
                })),
              },
              {
                name: "weight",
                label: "weight",
                type: "number",
                min: 1,
                max: 100,
                required: true,
              },
              {
                name: "recurrenceDays",
                label: "recurrence",
                type: "number",
                min: 1,
                max: 365,
              },
            ]}
            onSave={async (data) => {
              const startAt = new Date(data.startAt);
              const dueAt = new Date(data.dueAt);
              if (dueAt < startAt) throw t("dueBeforeStart");
              const payload = {
                ...data,
                startAt: startAt.toISOString(),
                dueAt: dueAt.toISOString(),
                weight: Number(data.weight),
                recurrenceDays: data.recurrenceDays
                  ? Number(data.recurrenceDays)
                  : null,
              };
              const file = referenceInput.current?.files?.[0];
              let body: typeof payload | FormData = payload;
              if (file) {
                if (file.size > attachmentLimitMb * 1024 * 1024) {
                  throw t("fileTooLarge", { limit: attachmentLimitMb });
                }
                const form = new FormData();
                form.append("task", JSON.stringify(payload));
                form.append("file", file);
                body = form;
              }
              setTaskAction({
                kind: "create",
                taskTitle: data.title,
                run: () => save("/tasks", body),
              });
            }}
          >
            <label className="task-reference-field">
              <span>
                <Paperclip size={16} /> {t("referenceFile")}
              </span>
              <input
                ref={referenceInput}
                type="file"
                accept={attachmentTypes}
              />
              <small>
                {t("attachmentFormats", { limit: attachmentLimitMb })}
              </small>
            </label>
          </DataForm>
        </Modal>
      )}
      {selected && (
        <Modal
          title={task?.title ?? t("loading")}
          onClose={() => {
            setSelected(null);
            setReview("");
          }}
        >
          {detail.isError ? (
            <p className="error">{t("accessError")}</p>
          ) : !task ? (
            <p>{t("loading")}</p>
          ) : (
            <div className="task-detail">
              <div className="detail-badges">
                <Badge value={task.status} />
                <Badge value={task.priority} />
              </div>
              <p className="description">{task.description}</p>
              <dl>
                <dt>{t("assignee")}</dt>
                <dd>{task.assignee.name}</dd>
                <dt>{t("assignedBy")}</dt>
                <dd>{task.creator?.name ?? "—"}</dd>
                <dt>{t("department")}</dt>
                <dd>{task.department.name}</dd>
                <dt>{t("startDate")}</dt>
                <dd>
                  {task.startAt ? new Date(task.startAt).toLocaleString() : "—"}
                </dd>
                <dt>{t("due")}</dt>
                <dd>{new Date(task.dueAt).toLocaleString()}</dd>
                <dt>{t("completedOn")}</dt>
                <dd>
                  {task.completedAt
                    ? new Date(task.completedAt).toLocaleString()
                    : t("notCompleted")}
                </dd>
                <dt>{t("weight")}</dt>
                <dd>{task.weight}</dd>
              </dl>
              <div className="task-actions">
                {canModify("tasks") &&
                  (task.assigneeId === user.id || admin) &&
                  ["TODO", "REJECTED"].includes(task.status) && (
                    <Button
                      disabled={mutation.isPending}
                      onClick={() =>
                        confirmStatusChange(task, "start", "IN_PROGRESS")
                      }
                    >
                      {t("start")}
                    </Button>
                  )}
                {canModify("tasks") &&
                  (task.assigneeId === user.id || admin) &&
                  task.status === "IN_PROGRESS" && (
                    <Button
                      disabled={mutation.isPending}
                      onClick={() =>
                        confirmStatusChange(task, "submit", "IN_REVIEW")
                      }
                    >
                      {t("submit")}
                    </Button>
                  )}
                {manager &&
                  canModify("approvals") &&
                  task.status === "IN_REVIEW" &&
                  task.assigneeId !== user.id && (
                    <>
                      <label>
                        {t("comment")}
                        <textarea
                          value={review}
                          maxLength={2000}
                          onChange={(e) => setReview(e.target.value)}
                        />
                      </label>
                      <Button
                        disabled={mutation.isPending}
                        onClick={() =>
                          mutate(
                            "/tasks/" + task.id + "/status",
                            { status: "COMPLETED", comment: review },
                            "patch",
                          ).catch(() => {})
                        }
                      >
                        <CheckCheck size={16} />
                        {t("approve")}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={mutation.isPending}
                        onClick={() =>
                          confirmStatusChange(task, "requestChanges", "REJECTED")
                        }
                      >
                        {t("reject")}
                      </Button>
                    </>
                  )}
                {task.assigneeId === user.id && task.status === "IN_REVIEW" && (
                  <p>{t("noSelfApproval")}</p>
                )}
              </div>
              <h3>{t("decisions")}</h3>
              {task.approvals?.length ? (
                task.approvals.map((a) => (
                  <article className="decision" key={a.id}>
                    <Badge value={a.decision} />
                    <strong>{a.reviewer.name}</strong>
                    <time>{new Date(a.createdAt).toLocaleString()}</time>
                    {a.comment && <p>{a.comment}</p>}
                  </article>
                ))
              ) : (
                <p>{t("noDecision")}</p>
              )}
              <h3>{t("attachments")}</h3>
              <TaskAttachments
                key={task.id}
                files={task.attachments}
                download={download}
              />
              {canModify("tasks") && (
                <label className="upload-label">
                  <Paperclip size={17} />
                  {t("upload")}
                  <small>
                    {t("attachmentFormats", { limit: attachmentLimitMb })}
                  </small>
                  <input
                    type="file"
                    accept={attachmentTypes}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const data = new FormData();
                      data.append("file", f);
                      try {
                        await mutate(
                          "/tasks/" + task.id + "/attachments",
                          data,
                        );
                      } catch {}
                      e.target.value = "";
                    }}
                  />
                </label>
              )}
              <h3>{t("history")}</h3>
              <div className="timeline">
                {task.history?.map((h) => (
                  <div key={h.id}>
                    <span />
                    <p>
                      {h.action}
                      <small>{new Date(h.createdAt).toLocaleString()}</small>
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Modal>
      )}
      {taskAction && (
        <Modal
          title={t("confirmTaskAction")}
          onClose={taskActionPending ? undefined : closeTaskAction}
          className="task-action-modal"
        >
          <p className="task-action-title">{taskAction.taskTitle}</p>
          <div role="status">
            {taskActionPending && (
              <div
                className="task-action-loading"
                tabIndex={-1}
                ref={(element) => element?.focus({ preventScroll: true })}
              >
                <LoaderCircle size={20} className="spin" aria-hidden="true" />
                {t(taskActionLabels[taskAction.kind][1])}
              </div>
            )}
          </div>
          {!taskActionPending && (
            <>
              {taskActionError && (
                <p className="error" role="alert">
                  {taskActionError}
                </p>
              )}
              <div className="task-action-buttons">
                <Button variant="outline" onClick={closeTaskAction}>
                  {t("cancel")}
                </Button>
                <Button onClick={confirmTaskAction}>
                  {t(taskActionLabels[taskAction.kind][0])}
                </Button>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
