const paths: Record<string, any> = {};
const endpoints = [
  ["post", "/auth/login", "Sign in", "Login"],
  ["post", "/auth/refresh", "Rotate refresh cookie"],
  ["post", "/auth/logout", "Sign out"],
  [
    "get",
    "/health/database",
    "Administrator database readiness and replica replay lag",
  ],
  ["get", "/auth/me", "Current user"],
  ["get", "/auth/session", "Current session and inactivity deadline"],
  ["post", "/auth/activity", "Record explicit user activity"],
  [
    "patch",
    "/auth/session",
    "Set idle logout to 1, 3, 5, or 15 minutes",
    "SessionSettings",
  ],
  ["post", "/auth/password", "Change password", "Password"],
  ["get", "/tasks", "List scoped tasks"],
  [
    "get",
    "/tasks/board",
    "Scoped board columns with independent page_STATUS parameters",
  ],
  ["post", "/tasks", "Assign task", "TaskInput"],
  ["get", "/tasks/{id}", "Task details"],
  ["patch", "/tasks/{id}/status", "Work or review task", "Transition"],
  ["post", "/tasks/{id}/attachments", "Upload PDF PNG JPEG"],
  ["get", "/attachments/{id}", "Download authorized file"],
  ["get", "/departments", "List departments"],
  ["post", "/departments", "Create department", "DepartmentInput"],
  ["patch", "/departments/{id}", "Rename department", "DepartmentInput"],
  ["get", "/users", "List team members"],
  ["get", "/employees", "List employees"],
  [
    "post",
    "/users",
    "Create user and return one-time display of temporary password",
    "UserInput",
  ],
  [
    "patch",
    "/users/{id}",
    "Edit member profile or account access",
    "UserAccess",
  ],
  [
    "post",
    "/users/{id}/reset-password",
    "Reset a member password and return a temporary password",
  ],
  ["get", "/assignment", "Department and assignee options"],
  ["put", "/roles/{role}", "Set modules available to a role", "RoleModules"],
  ["get", "/roles", "Role permissions"],
  ["get", "/dashboards", "Live statistics"],
  ["get", "/kpis", "Live KPIs"],
  ["get", "/approvals", "Awaiting review"],
  ["get", "/notifications", "List notifications"],
  ["get", "/notifications/unread", "Unread notification count"],
  ["patch", "/notifications/{id}/read", "Mark read"],
  ["patch", "/notifications/read-all", "Mark all notifications read"],
  ["get", "/audit", "Audit trail"],
  ["get", "/reports/{format}", "Export CSV XLSX PDF"],
  ["get", "/reports/assignees", "List assignees available in task reports"],
  ["get", "/reports/preview", "Preview report rows and summary"],
];
for (const [method, path, summary, schema] of endpoints) {
  const parameters: any[] = [];
  if (path.includes("{role}"))
    parameters.push({
      in: "path",
      name: "role",
      required: true,
      schema: { type: "string", enum: ["DIRECTOR", "MANAGER", "EMPLOYEE"] },
    });
  if (["/reports/preview", "/reports/{format}"].includes(path))
    parameters.push({ in: "query", name: "assigneeId", description: "Filter the tasks report by assignee", schema: { type: "string", format: "uuid" } });
  if (["/reports/preview", "/reports/{format}"].includes(path))
    parameters.push({
      in: "query",
      name: "module",
      schema: {
        type: "string",
        enum: [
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
        ],
      },
    });
  if (path === "/reports/preview")
    parameters.push(
      ...["page", "limit"].map((name) => ({
        in: "query",
        name,
        schema: { type: "integer", minimum: 1 },
      })),
    );
  if (path === "/tasks/board")
    for (const stage of [
      "TODO",
      "IN_PROGRESS",
      "IN_REVIEW",
      "COMPLETED",
      "REJECTED",
    ])
      parameters.push({
        in: "query",
        name: "page_" + stage,
        schema: { type: "integer", minimum: 1 },
      });
  if (method === "get" && ["/tasks", "/tasks/board"].includes(path))
    parameters.push(
      {
        in: "query",
        name: "period",
        schema: { type: "string", enum: ["week", "all"], default: "all" },
      },
      { in: "query", name: "overdue", schema: { type: "string", enum: ["1"] } },
    );
  if (path === "/notifications" && method === "get")
    parameters.push({
      in: "query",
      name: "includeCounts",
      schema: { type: "string", enum: ["1"] },
    });
  if (path.includes("{id}"))
    parameters.push({
      in: "path",
      name: "id",
      required: true,
      schema: { type: "string", format: "uuid" },
    });
  if (path.includes("{format}"))
    parameters.push({
      in: "path",
      name: "format",
      required: true,
      schema: { type: "string", enum: ["csv", "xlsx", "pdf"] },
    });
  if (
    method === "get" &&
    [
      "/tasks",
      "/tasks/board",
      "/users",
      "/employees",
      "/audit",
      "/notifications",
      "/approvals",
    ].includes(path)
  )
    for (const name of [
      "page",
      "limit",
      "search",
      "status",
      "departmentId",
      "sort",
      "order",
    ])
      parameters.push({
        in: "query",
        name,
        schema: {
          type: ["page", "limit"].includes(name) ? "integer" : "string",
        },
      });
  const entry: any = {
    summary,
    security:
      path.startsWith("/auth/") &&
      !["/auth/me", "/auth/password"].includes(path)
        ? []
        : [{ bearerAuth: [] }],
    parameters,
    responses: {
      200: { description: "Success" },
      201: { description: "Created" },
      400: { description: "Invalid request" },
      401: { description: "Sign in required" },
      403: { description: "Permission denied" },
      404: { description: "Not found" },
      409: { description: "Conflict" },
    },
  };
  if (schema)
    entry.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/" + schema },
        },
      },
    };
  if (path === "/tasks" && method === "post")
    entry.requestBody.content["multipart/form-data"] = {
      schema: {
        type: "object",
        required: ["task"],
        properties: {
          task: { type: "string", description: "TaskInput encoded as JSON" },
          file: {
            type: "string",
            format: "binary",
            description: "Optional PDF, PNG, or JPEG reference",
          },
        },
      },
    };
  if (path.endsWith("/attachments"))
    entry.requestBody = {
      required: true,
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            required: ["file"],
            properties: { file: { type: "string", format: "binary" } },
          },
        },
      },
    };
  (paths[path] ??= {})[method] = entry;
}
const str = { type: "string" },
  uuid = { type: "string", format: "uuid" },
  role = { type: "string", enum: ["ADMIN", "DIRECTOR", "MANAGER", "EMPLOYEE"] };
export const openapi = {
  openapi: "3.0.3",
  info: {
    title: "Bgroceries Performance API",
    version: "1.0.0",
    description:
      "5 minute session-bound bearer tokens. Rotating HttpOnly refresh cookie. Server-enforced 1, 3, 5, or 15 minute inactivity timeout and 8 hour absolute session limit. Only POST /auth/activity renews idle time. Manager access scoped to department. No self approval. page/limit pagination; task filters: search/status/departmentId/sort/order.",
  },
  servers: [{ url: "/api" }],
  paths,
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
    schemas: {
      SessionSettings: {
        type: "object",
        additionalProperties: false,
        required: ["idleTimeoutMinutes"],
        properties: {
          idleTimeoutMinutes: { type: "integer", enum: [1, 3, 5, 15] },
        },
      },
      Login: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: { type: "string", format: "email" },
          password: str,
        },
      },
      RoleModules: {
        type: "object",
        required: ["modules"],
        properties: {
          modules: { type: "array", items: { type: "string" } },
          modifyModules: { type: "array", items: { type: "string" } },
        },
      },
      Password: {
        type: "object",
        required: ["currentPassword", "newPassword"],
        properties: {
          confirmPassword: {
            type: "string",
            description:
              "Must match the new password when supplied. Required on first login.",
          },
          currentPassword: str,
          newPassword: { type: "string", minLength: 12 },
        },
      },
      TaskInput: {
        type: "object",
        required: ["title", "assigneeId", "departmentId", "dueAt"],
        properties: {
          title: str,
          description: str,
          assigneeId: uuid,
          departmentId: uuid,
          startAt: { type: "string", format: "date-time", nullable: true },
          dueAt: { type: "string", format: "date-time" },
          priority: {
            type: "string",
            enum: ["LOW", "MEDIUM", "HIGH", "URGENT"],
          },
          weight: {
            type: "number",
            minimum: 0,
            exclusiveMinimum: true,
            maximum: 100,
          },
          recurrenceDays: {
            type: "integer",
            minimum: 1,
            maximum: 365,
            nullable: true,
          },
        },
      },
      Transition: {
        type: "object",
        required: ["status"],
        properties: {
          status: {
            type: "string",
            enum: ["IN_PROGRESS", "IN_REVIEW", "COMPLETED", "REJECTED"],
          },
          comment: str,
        },
      },
      DepartmentInput: {
        type: "object",
        required: ["name"],
        properties: { name: str },
      },
      UserInput: {
        type: "object",
        required: ["email", "name", "role", "departmentId"],
        properties: {
          email: { type: "string", format: "email" },
          name: str,
          position: { type: "string", maxLength: 100, nullable: true },
          role,
          departmentId: { ...uuid, nullable: true },
        },
      },
      UserAccess: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 2, maxLength: 100 },
          email: { type: "string", format: "email" },
          position: { type: "string", maxLength: 100, nullable: true },
          active: { type: "boolean" },
          role,
          departmentId: { ...uuid, nullable: true },
        },
      },
    },
  },
};
