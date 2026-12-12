import csv
import io
import re
from datetime import datetime, timedelta

from fastapi.responses import Response

from ..config.settings import ROOT
from ..modules.tasks import COUNTS, dashboard, metrics, summarize, task_records
from ..modules.workspace import departments
from ..repositories.database import one, rows, scope
from ..services.security import ROLES, role_policy
from ..utils.dates import iso
from ..validators.fields import identifier, paging, require

TITLES = dict(
    tasks="Tasks",
    overview="Overview",
    kpis="Performance",
    departments="Departments",
    employees="Team members",
    notifications="Notifications",
    audit="Audit log",
    approvals="Approvals",
    positions="KPI by position",
    personal="My KPI",
    roles="Manage roles",
)
KEYS = [
    "total",
    "completed",
    "inReview",
    "overdue",
    "completionRate",
    "onTimeRate",
    "weightedScore",
]
LABELS = [
    "Total",
    "Approved",
    "In review",
    "Overdue",
    "Completion %",
    "On time %",
    "Weighted score %",
]
DATES = {"Date", "Start date", "Due date", "Completed on", "Created on"}


def report(ctx, source):
    db, u = ctx.db, ctx.user

    def sqlrows(query, params=()):
        if ctx.preview:
            ctx.report_total = one(
                db, "SELECT count(*) n FROM (" + query + ") bounded", params
            )["n"]
            query = "SELECT * FROM (" + query + ") bounded LIMIT %s OFFSET %s"
            params = [*params, *ctx.preview]
        return [
            [
                iso(v)
                if isinstance(v, datetime)
                else str(v).lower()
                if isinstance(v, bool)
                else v
                if v is not None
                else ""
                for v in r.values()
            ]
            for r in rows(db, query, params)
        ]

    if source == "employees":
        where, args = scope(u, "user")
        return (
            ["Name", "Email", "Department", "Position", "Role", "Active"],
            sqlrows(
                'SELECT u.name,u.email,d.name AS department,u.position,u.role,u.active FROM "User" u LEFT JOIN "Department" d ON d.id=u."departmentId" WHERE '
                + where
                + " ORDER BY u.name,u.id LIMIT 10000",
                args,
            ),
            None,
        )
    if source == "notifications":
        return (
            ["Date", "Message", "Read"],
            sqlrows(
                'SELECT "createdAt",message,read FROM "Notification" WHERE "userId"=%s ORDER BY "createdAt" DESC,id DESC LIMIT 10000',
                (u["id"],),
            ),
            None,
        )
    if source == "audit":
        return (
            ["Date", "Actor", "Action", "Entity"],
            sqlrows(
                'SELECT a."createdAt",u.name,a.action,a."entityId" FROM "Audit" a JOIN "User" u ON u.id=a."actorId" ORDER BY a."createdAt" DESC,a.id DESC LIMIT 10000'
            ),
            None,
        )
    if source == "roles":
        ps = [role_policy(db, r) for r in ROLES]
        return (
            ["Role", "Modules", "Modify"],
            [
                [p["role"], ", ".join(p["modules"]), ", ".join(p["modifyModules"])]
                for p in ps
            ],
            None,
        )
    if source == "departments":
        return (
            ["Department", "Members", "Tasks", *LABELS[1:]],
            [
                [d["name"], d["_count"]["users"], *[d["performance"][k] for k in KEYS]]
                for d in departments(ctx)
            ],
            None,
        )
    if source == "approvals":
        where, args = scope(u)
        return (
            [
                "Task",
                "Department",
                "Assignee",
                "Reviewer",
                "Decision",
                "Comment",
                "Date",
            ],
            sqlrows(
                """SELECT t.title,d.name department,a.name assignee,r.name reviewer,p.decision,p.comment,p."createdAt" FROM "Approval" p JOIN "Task" t ON t.id=p."taskId" JOIN "Department" d ON d.id=t."departmentId" JOIN "User" a ON a.id=t."assigneeId" JOIN "User" r ON r.id=p."reviewerId" WHERE """
                + where
                + ' ORDER BY p."createdAt" DESC,p.id DESC LIMIT 10000',
                args,
            ),
            None,
        )
    assignee = ctx.query.get("assigneeId") if source == "tasks" else None
    uid = (
        identifier(assignee)
        if assignee is not None
        else u["id"]
        if source == "personal"
        else None
    )
    if source == "tasks":
        where, args = scope(u)
        extra = ' AND t."assigneeId"=%s' if uid else ""
        user_args = [uid] if uid else []
        cap = "LIMIT 10000" if uid is None else ""
        if ctx.preview:
            groups = rows(
                db,
                "SELECT t.status,"
                + COUNTS
                + ' FROM (SELECT status,weight,"completedAt","dueAt" FROM "Task" t WHERE '
                + where
                + extra
                + ' ORDER BY t."dueAt",t.id '
                + cap
                + ") t GROUP BY t.status",
                args + user_args,
            )
            summary = summarize(groups)
            ctx.report_total = summary["total"]
            limit, offset = ctx.preview
            tasks = task_records(
                ctx,
                extra,
                [*user_args, min(limit, max(0, summary["total"] - offset)), offset],
                "LIMIT %s OFFSET %s",
            )
        else:
            tasks = task_records(ctx, extra, user_args, cap)
            summary = metrics(tasks)

        def task_row(t):
            return [
                t["title"],
                t["description"],
                t["department"]["name"],
                t["assignee"]["name"],
                t["position"] or "",
                t["creator"]["name"],
                t["status"],
                t["priority"],
                *[iso(t[k]) for k in ("startAt", "dueAt", "completedAt", "createdAt")],
                t["weight"],
                t["recurrenceDays"] or "",
            ]

        return (
            [
                "Title",
                "Description",
                "Department",
                "Assignee",
                "Position",
                "Assigned by",
                "Status",
                "Priority",
                "Start date",
                "Due date",
                "Completed on",
                "Created on",
                "Weight",
                "Repeat (days)",
            ],
            [task_row(t) for t in tasks],
            summary,
        )
    chart = dashboard(ctx)
    summary = {
        k: (chart["personal"] if source == "personal" else chart)[k] for k in KEYS
    }
    if source in ("personal", "positions"):
        keys = [k for k in KEYS if k != "completionRate"]
        tail = [
            "Assigned",
            "Approved",
            "In review",
            "Overdue",
            "On time %",
            "Weighted score %",
        ]
        if source == "personal":
            return (
                ["Name", "Position", *tail],
                [[u["name"], u["position"] or "", *[summary[k] for k in keys]]],
                summary,
            )
        return (
            ["Position", "People", *tail],
            [
                [p["position"] or "Unassigned", p["headcount"], *[p[k] for k in keys]]
                for p in chart["positions"]
            ],
            summary,
        )
    by_dept = source == "overview"
    return (
        [*(["Department"] if by_dept else ["Name", "Position"]), *LABELS],
        [
            [
                p["name"],
                *([] if by_dept else [p["position"] or ""]),
                *[p[k] for k in KEYS],
            ]
            for p in chart["departments" if by_dept else "members"]
        ],
        summary,
    )


def report_route(ctx):
    select = ctx.path == "/reports/assignees"
    source = "tasks" if select else ctx.query.get("module", "tasks")
    require(source in TITLES)
    require(
        (
            ctx.user["role"] == "ADMIN"
            if source == "roles"
            else ("kpis" if source in ("personal", "positions") else source)
            in ctx.policy["modules"]
        ),
        403,
        "Module access denied",
    )
    if select:
        where, args = scope(ctx.user, "user")
        if ctx.user["role"] == "MANAGER":
            where += ' OR EXISTS(SELECT 1 FROM "Task" t WHERE t."assigneeId"=u.id AND t."departmentId"=%s)'
            args.append(ctx.user["departmentId"])
        return rows(
            ctx.db,
            'SELECT u.id,u.name,u.email FROM "User" u WHERE '
            + where
            + " ORDER BY u.name,u.id",
            args,
        )
    ctx.preview = paging(ctx.query)[1:] if ctx.path.endswith("/preview") else None
    ctx.report_total = None
    headers, values, summary = report(ctx, source)
    if ctx.path.endswith("/preview"):
        _, limit, offset = paging(ctx.query)
        return dict(
            headers=headers,
            rows=values[offset : offset + limit]
            if ctx.report_total is None
            else values,
            total=len(values) if ctx.report_total is None else ctx.report_total,
            **({"summary": summary} if summary else {}),
        )
    fmt = ctx.params["format"]
    require(fmt in ("csv", "xlsx", "pdf"))
    labels = [
        h + " (UTC+7)"
        if h in DATES
        else {"Active": "Account status", "Read": "Read status"}.get(h, h)
        for h in headers
    ]

    def display(h, v):
        if v != "" and h in DATES:
            return (datetime.fromisoformat(v) + timedelta(hours=7)).replace(tzinfo=None)
        if h in ("Active", "Read"):
            return (
                ("Active" if v == "true" else "Inactive")
                if h == "Active"
                else ("Read" if v == "true" else "Unread")
            )
        if h in ("Status", "Role", "Decision", "Priority", "Action"):
            return {
                "TODO": "To do",
                "COMPLETED": "Approved",
                "REJECTED": "Changes requested",
                "ADMIN": "Administrator",
            }.get(v, v.replace("_", " ").capitalize())
        return v

    data = [[display(h, v) for h, v in zip(headers, row)] for row in values]
    if fmt == "csv":
        buf = io.StringIO(newline="")
        writer = csv.writer(buf, quoting=csv.QUOTE_ALL)
        for row in [labels, *data]:
            writer.writerow(
                [
                    "'" + v
                    if isinstance(v, str) and re.match(r"^(?:\s*[=+@-]|[\t\r\n])", v)
                    else v
                    for v in row
                ]
            )
        content = "\ufeff" + buf.getvalue().removesuffix("\r\n")
        mime = "text/csv"
    elif fmt == "xlsx":
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.utils import get_column_letter

        book = Workbook()

        def sheet(ws, title, labels, data):
            ws.title = title
            ws.append(labels)
            for row in data:
                ws.append(row)
            for r in ws.iter_rows():
                for cell in r:
                    if cell.row == 1:
                        cell.font = Font(bold=True, color="FFFFFF")
                        cell.fill = PatternFill("solid", fgColor="20564A")
                    elif isinstance(cell.value, str):
                        cell.data_type = "s"
                    elif isinstance(cell.value, datetime):
                        cell.number_format = "yyyy-mm-dd hh:mm:ss"
                    elif isinstance(cell.value, (int, float)) and (
                        labels[cell.column - 1].endswith("%")
                        or title == "KPI summary"
                        and str(ws.cell(cell.row, 1).value).endswith("%")
                    ):
                        cell.value /= 100
                        cell.number_format = "0%"
                    cell.alignment = Alignment(vertical="top", wrap_text=True)
            for i, label in enumerate(labels, 1):
                ws.column_dimensions[get_column_letter(i)].width = min(
                    60, max(14, len(label) + 5, *[len(str(r[i - 1])) + 2 for r in data])
                )
            ws.freeze_panes = "B2" if len(labels) > 6 else "A2"
            ws.auto_filter.ref = ws.dimensions
            ws.print_title_rows = "1:1"

        sheet(book.active, TITLES[source], labels, data)
        if summary:
            sheet(
                book.create_sheet(),
                "KPI summary",
                ["Metric", "Value"],
                [
                    [label, summary[k]]
                    for k, label in zip(KEYS, ["Total tasks", *LABELS[1:]])
                ],
            )
        buf = io.BytesIO()
        book.save(buf)
        content = buf.getvalue()
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        from fpdf import FPDF

        comparison = any(h.endswith("%") for h in headers)

        class ReportPDF(FPDF):
            def header(self):
                self.set_font("Khmer", size=9)
                self.set_text_color(32, 86, 74)
                self.cell(
                    0,
                    7,
                    f"B’GROCERIES    |    {TITLES[source]}    /    {self.page_no()}",
                    new_x="LMARGIN",
                    new_y="NEXT",
                )
                self.set_draw_color(182, 205, 195)
                self.line(self.l_margin, self.y, self.w - self.r_margin, self.y)
                self.ln(5)

        pdf = ReportPDF(orientation="L" if comparison else "P", format="A4")
        pdf.add_font("Khmer", fname=str(ROOT / "assets" / "NotoSansKhmer-Regular.ttf"))
        pdf.set_text_shaping(True)
        pdf.set_author("B'GROCERIES")
        pdf.set_title(TITLES[source] + " report")
        pdf.add_page()
        pdf.set_font_size(20)
        pdf.multi_cell(0, 9, TITLES[source] + " report", new_x="LMARGIN")
        pdf.set_font_size(10)
        pdf.multi_cell(0, 6, f"{len(data):,} records", new_x="LMARGIN")
        if summary:
            pdf.multi_cell(
                0,
                6,
                "    ·    ".join(
                    f"{label}  {summary[k]}" for k, label in zip(KEYS, LABELS)
                ),
                new_x="LMARGIN",
            )
        pdf.ln(3)
        if not data:
            pdf.cell(0, 6, "This report has no records.")
        elif comparison:
            from fpdf.fonts import FontFace

            with pdf.table(
                col_widths=[
                    2.3 if h in ("Department", "Position", "Name") else 1
                    for h in labels
                ],
                headings_style=FontFace(color=(255, 255, 255), fill_color=(32, 86, 74)),
                line_height=5,
                padding=1,
            ) as table:
                table.row(labels)
                for row in data:
                    table.row(
                        [
                            str(v) + ("%" if h.endswith("%") else "")
                            for h, v in zip(labels, row)
                        ]
                    )
        else:
            for i, row in enumerate(data, 1):
                pdf.set_font_size(13)
                if pdf.will_page_break(20):
                    pdf.add_page()
                pdf.multi_cell(0, 7, f"{i}.   {row[0]}", new_x="LMARGIN")
                pdf.set_font_size(9)
                for h, v in zip(labels[1:], row[1:]):
                    if v != "":
                        pdf.multi_cell(0, 5, f"{h}     {v}", new_x="LMARGIN")
                pdf.ln(4)
        content = bytes(pdf.output())
        mime = "application/pdf"
    return Response(
        content,
        media_type=mime,
        headers={
            "Content-Disposition": f'attachment; filename="bgroceries-{source}.{fmt}"'
        },
    )
