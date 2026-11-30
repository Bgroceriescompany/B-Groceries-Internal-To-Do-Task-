# Application performance audit

30 November 2026 · Baseline revision `f2740b3` · React, Express, Prisma and Neon PostgreSQL

## Production findings

The supplied API host routed both a public OpenAPI request and an unauthenticated session request through Singapore to a function executing in Northern Virginia. The response header contained `sin1::iad1`. The workspace’s Neon endpoint is in AWS `ap-southeast-1`, Singapore. The session request returned the expected JSON 401 in 822 ms, without performing a database read. OpenAPI returned JSON 200 in 474 ms. These two workstation observations include HTTP setup and routing. The deployed Vercel environment’s secret database URL was unavailable for independent comparison. The new configuration selects `sin1` explicitly. [Vercel response headers](https://vercel.com/docs/headers/response-headers) · [Region mapping](https://vercel.com/docs/regions)

The original board issued five concurrent HTTP requests. Each repeated live authorization, loaded related records and counted a status column. The baseline counted 50 driver calls for a manager opening a populated board. A single list used ten. With intercontinental database calls, small response bodies offer little protection against repeated network waits.

A separate read-only connection from the workstation to the configured Neon database took **561–1,394 ms** to establish across three probes. Warm round trips for `SELECT 1` ranged from **44 to 341 ms**. Production table estimates were seven tasks, four users, 60 notifications and 58 audit rows. Representative task-page, task-count and audit-page plans took **0.051–0.635 ms** on PostgreSQL. Snapshots showed one or two connections including the diagnostic client, zero lock waiters and zero sessions idle in a transaction. These snapshots cannot exclude contention during peak load.

## Query and application changes

| Path | Implementation |
|---|---|
| Authentication, sessions and activity | One parameterized statement joins the live session, family, account and role policy. Every protected request checks revocation, active status, credential versions, expiry and idle timeout. It selects the fields needed by the request and excludes password and refresh-token hashes. Role grants are reused only within that check. Explicit activity retains its conditional write, live recheck and retry. |
| Tasks and approvals | One statement returns the exact count and the requested page, including creator, assignee and department. Joins enrich the page after filtering and sorting. An empty or out-of-range page retains the total. Approval statuses, weekly boundaries, overdue behavior and stable ID tie-breaking are preserved. |
| Kanban | Additive `GET /api/tasks/board` ranks scoped IDs by status, applies independent page offsets, and joins the displayed card fields. For example, `?limit=10&page_TODO=2&page_IN_REVIEW=3&period=week`. An empty column gets an empty array and a total. The Tasks module grant is required. |
| Dashboard and KPIs | PostgreSQL aggregates counts, weights, overdue and on-time completions by member, department and status. Node combines those groups using the existing percentage rules. The active position roster is fetched concurrently and preserves people with zero assignments. The dashboard and KPI routes share this implementation. |
| Departments and users | Department metrics use grouped task summaries. Department rows, summaries and scoped membership totals load concurrently. The user directory overlaps the paginated read and count. Both directory operations used separate PostgreSQL READ COMMITTED snapshots in the old array transaction as well. |
| Notifications | A single statement pages the owner’s notifications, resolves only visible task links, and optionally counts unread and total rows. The original array and counted response shapes are preserved. A count-only route serves the navigation badge. |
| Audit and task activity history | The audit page joins actor names and its exact total in one statement, with an ID tie-breaker. Task detail still supplies scoped history, reviewers and attachment metadata. Existing mutation-and-audit transactions remain in place. |
| Other duplicate work | Role administration and role exports load policies once. Recurrence creation uses the unique parent constraint to claim a child and creates history/notifications only for a successful insert. Upload authorization reads a scoped task ID instead of loading its history and attachments. |

## Primary and read replica routing

The backend uses Prisma 7 with the node-postgres adapter. A module-level router reuses a primary and an optional replica pool across warm requests. On Vercel the default maximums per instance are four primary connections and two replica connections. The primary defaults to ten in a long-running process. Both pools retire idle clients after 60 seconds. Each worker or function instance has its own connection budget. The inspected Neon primary uses a direct endpoint. Use the primary and read-only connection settings for the same Neon branch, database and schema. Pool capacity multiplies with deployment concurrency.

| Data or operation | Target and consistency |
|---|---|
| Dashboard, KPIs, department list, scoped task lists, Kanban and historical audit | Eligible for replica routing after a live primary authorization check. Each SQL query applies the existing user or department scope. |
| Report preview and export | Tasks, overview, KPIs, departments, positions, personal and audit can use the replica. Approvals, employees, notifications and roles use the primary. Flat task, approval, employee, notification and audit previews page in PostgreSQL. Task summary and total retain the export’s existing 10,000-row cap. |
| Immediate and operational reads | Sessions, permission and role checks, users, approvals, notifications and unread counts, task details/history/attachments and assignment checks use the primary. An explicitly invalidated frontend query requests the primary for its refresh. API clients can also set `X-Read-Consistency: primary`. |
| Mutations and maintenance | Writes, locks, migrations and business transactions use the primary. Transaction callbacks retain their connection. The routing layer retries no writes. |

The authorization query also reads the primary WAL insert position and, on Neon, branch metadata. Each routed operation checks recovery state, branch identity and replay position on the same replica connection as the data query. Replay must cover the primary position observed for that request. This protects read-after-write and avoids disclosing formerly visible data after a task is reassigned. It adds four replica driver calls on a healthy routed request for transaction control and replay validation. The configured Neon primary supplied the required metadata in a read-only diagnostic. The hosted replica’s readiness still needs confirmation in the deployment. Neon read-only computes share storage with their primary. Local integration tests used physical streaming replication. [Neon read replicas](https://neon.com/blog/read-replicas-prisma)

**Failure handling.** Lag sends an eligible operation to the primary once in a read-only transaction. A connection failure or invalid topology opens a 15-second circuit with one recovery probe per warm instance. The replica pool limits connection acquisition to 1.2 seconds and driver query waits to 2.5 seconds. The replica transaction has a five-second deadline. Fallback limits are one concurrent read and 20 attempts per ten seconds per instance, plus two concurrent fallback data operations across the primary database, coordinated with transaction-scoped advisory locks. Excess traffic receives HTTP 503. The fallback transaction has a one-second acquisition budget, a 3.5-second transaction deadline and a 2.5-second SQL statement timeout. Ordinary SQL and application errors propagate directly.

## Frontend and navigation

TanStack Query now owns a separate in-memory cache for each session and authorization scope. Old queries are cancellable, and a late 401 cannot retry an operation under a different session. Fresh dashboard/KPI and board results are reused across navigation. The initial login/refresh user response seeds the connection indicator, eliminating the immediate duplicate `/auth/me` read. The default freshness window is 15 seconds. Dashboard/KPI, audit and report previews use 30 seconds, and departments and assignment data use 60 seconds. Background session and notification checks continue. The board and report explorer have separate lazy chunks. Independent column pagination, debounced search and existing visual controls are preserved.

**HTTP requests eliminated.** Opening or polling the five-column board takes one HTTP request instead of five. A fresh board revisit issued zero requests in the browser test. Opening a session saves the immediate profile request. The off-page notification poll still makes one request but now retrieves only the unread count.

## Final benchmark with replica routing enabled and disabled

Each column below comes from a separate sequential run on the same loopback PostgreSQL primary/standby setup. Each run created a fresh database schema with 1,000 tasks, 100 notifications and 100 audit rows, discarded two warm-ups and measured 15 requests per case. Each timing cell gives p50 / p95 in milliseconds. With 15 observations p95 is the maximum. SQL counts are driver calls including transaction control. The original board time includes five parallel HTTP requests. All other cases and both optimized board cases use one request. The replica column includes the primary authorization call.

| Module | Original p50 / p95 | Optimized primary p50 / p95 | Replica enabled p50 / p95 | Original SQL | Optimized primary SQL | Enabled primary + replica SQL |
|---|---:|---:|---:|---:|---:|---:|
| Session | 7.6 / 9.5 | 4.6 / 6.0 | 4.4 / 5.4 | 2 | 1 | 1 + 0 |
| Tasks | 15.5 / 20.0 | 6.9 / 9.2 | 8.2 / 10.6 | 10 | 2 | 1 + 5 |
| Approvals | 9.0 / 12.5 | 5.8 / 11.8 | 6.3 / 8.4 | 10 | 2 | 2 + 0 |
| Dashboard / KPIs | 16.9 / 41.9 | 4.8 / 6.7 | 9.2 / 11.5 | 7 | 3 | 1 + 6 |
| Departments | 9.6 / 20.6 | 6.0 / 8.6 | 7.7 / 10.1 | 6 | 4 | 1 + 7 |
| Users | 6.2 / 8.4 | 6.1 / 8.6 | 6.0 / 7.8 | 8 | 4 | 4 + 0 |
| Notifications | 6.6 / 7.9 | 5.5 / 8.2 | 5.3 / 6.1 | 7 | 2 | 2 + 0 |
| Explicit session activity | 7.5 / 12.9 | 6.8 / 11.4 | 6.3 / 6.9 | 5 | 3 | 3 + 0 |
| Audit | 5.3 / 7.1 | 4.8 / 7.1 | 5.7 / 6.8 | 8 | 2 | 1 + 5 |
| Task report preview, page 2 | 32.7 / 45.8 | 6.7 / 13.2 | 10.4 / 13.2 | 7 | 6 | 1 + 9 |
| Five-column board | 32.8 / 51.0 | 7.6 / 9.3 | 7.3 / 11.1 | 50 | 2 | 1 + 5 |

Enabling the replica moved each eligible module’s data queries off the writer. The pinned transaction and replay checks added latency to several local routes relative to optimized primary-only execution. The measurements establish offload and single-request timings. Production tail latency, total supported throughput and the effect of the region change still require deployed traffic.

## Earlier primary-only network sensitivity benchmark

Both revisions ran against PostgreSQL 18 on loopback with the same generated fixture shape, schema migrations, Node runtime and benchmark code. The fixture contained 1,000 tasks, 100 notifications and 100 audit rows. A manager exercised the modules and a director read audit. Each case discarded two warm-ups. Times cover HTTP through Express, authentication, PostgreSQL and JSON. The board time covers all five legacy requests in parallel. SQL counts include transaction statements and relationship reads.

| Module | SQL calls before → after | Loopback p50 ms before → after | Loopback p95 ms before → after | With 50 ms per SQL result, p50 ms before → after |
|---|---:|---:|---:|---:|
| Session | 2 → 1 | 4.1 → 4.6 | 5.2 → 9.2 | 119.4 → 65.1 |
| Task list | 10 → 2 | 8.1 → 7.6 | 8.9 → 12.0 | 461.8 → 126.8 |
| Approvals | 10 → 2 | 7.6 → 6.8 | 10.5 → 16.0 | 473.4 → 134.0 |
| Dashboard / KPIs | 7 → 3 | 11.9 → 9.0 | 19.1 → 15.3 | 294.4 → 129.8 |
| Departments | 6 → 4 | 13.1 → 6.4 | 17.6 → 14.0 | 350.8 → 133.0 |
| Users | 8 → 4 | 6.1 → 9.5 | 7.2 → 10.7 | 490.0 → 185.8 |
| Notifications | 7 → 2 | 5.4 → 10.6 | 6.0 → 14.1 | 316.6 → 127.4 |
| Explicit session activity | 5 → 3 | 5.2 → 6.5 | 6.3 → 12.3 | 306.9 → 186.3 |
| Audit | 8 → 2 | 5.2 → 6.3 | 5.7 → 10.0 | 478.6 → 125.1 |
| Five-column board | 50 → 2 | 15.3 → 6.7 | 20.1 → 9.7 | 529.2 → 134.2 |

Loopback figures are 15 measured iterations per case. The p95 is the highest observation at this sample size. Several low-latency routes had a higher local p95. The controlled network test delivered every SQL response 50 ms later while preserving application concurrency and used five measured iterations per case. This isolates sensitivity to database round trips. Neither experiment measures the released application under production traffic.

On the local fixture, `pg_stat_statements` measured mean execution times of 1.174 ms for the board statement and 0.728 ms for the dashboard aggregation. The latter returned five grouped rows per call for 1,000 tasks assigned to one member. PostgreSQL execution time excludes checkout, transport, Express and browser time. The extension is absent from the configured Neon database, so production historical query rankings are unavailable. The production audit used read-only catalog inspection and bounded `EXPLAIN (ANALYZE, BUFFERS)` on representative SELECTs.

## Index and infrastructure decisions

**Indexes added — zero.** Deployed indexes include department/status/due date, assignee/status and creation date for tasks, family ID and user/revocation for sessions, user/read/creation date for notifications, and creation date for audit. On these small relations PostgreSQL chose inexpensive scans and sorts. The plans did not justify another composite index, a migration, or additional compute. The release adds no Redis service.

## Verification

- Both production builds passed. The final six-file suite passed all 57 tests with a physical standby. The primary-only integration run passed 52 tests and skipped the five tests that require a physical standby. Coverage includes session expiry and revocation, permissions, audit behavior, report preview/export parity and read/write routing.
- Added board comparisons across admin, manager and employee scopes, independent pages, empty or out-of-range columns, overdue and weekly filters, invalid pages, and an approvals-only role. Tests compare the legacy list JSON with Prisma’s original projection and SQL dashboard totals with the original KPI calculation.
- Browser checks covered one request for Kanban, a cached revisit, dashboard/KPI cache reuse, debounced search, lazy report preview, department counts, permission editing and three viewport widths. A delayed second-session response verified that the first user’s cards disappeared before the new data arrived.
- With standby replay paused, a direct standby query could not see a new committed row. The application returned the row from a read-only primary fallback and returned to the replica after replay resumed. Other tests checked the pinned connection, strong reads, refused connections, per-instance and fleet-wide fallback limits, and a single invocation for a failed write.
- The benchmark cross-checks per-request SQL counters against independent driver invocation counts and verifies that acquisition, database, authentication and JSON timings were populated.

## Deployment, observation and rollback

1. Run `npm ci`, `npm run build` and `npm run test:integration` with a disposable test database. The integration runner uses `bgroceries_test`. For all 57 tests, configure both localhost PostgreSQL test URLs in the backend environment, enable replica routing, set `REPLICA_ROUTING_TEST=1` and run the integration suite. The physical tests require a dedicated loopback standby where the fixture user can pause and resume replay. The benchmark requires loopback and cleans up its generated schema. Run `node --import tsx --env-file=backend/.env ops/benchmark-api.mjs --board` once per flag setting. The original application uses the same harness without `--board`. Use `--delay-50ms` for the controlled network sensitivity test or `--stats` with a local server preloading pg_stat_statements.
2. In Vercel Preview, use a test Neon branch with a primary and replica. Configure the existing server-only `DATABASE_URL` and `DATABASE_READ_URL`. The latter is the variable name confirmed for this project. Both URLs must identify the same database on the same branch. The replica inherits an omitted schema from the primary. Keep the normal authentication and application settings. `READ_REPLICA_ENABLED=true` enables routing explicitly, `false` forces primary-only, and leaving it unset enables routing when the replica URL exists. Docker Compose defaults to disabled. Optional per-instance limits are `DB_POOL_MAX` and `DB_REPLICA_POOL_MAX`. Keep database variables out of `VITE_*` and client bundles.
3. Deploy the frontend and API together using the root Vercel project. Check that function logs show `sin1` and compare it with both compute regions in the Neon console. The existing Production build deploys pending migrations and runs the project seed step. This release adds zero migrations. In Preview, check public `GET /api/health` for writer connectivity and authenticated administrator `GET /api/health/database` for `primary: true`, `replica: ready` and zero measured lag. Open a board, dashboard and audit under the appropriate roles. Check one board HTTP request, correct pages and totals, and a nonzero replica query count. Test write-and-refresh in Preview using fixture data.
4. Deploy and verify the candidate in Production with `READ_REPLICA_ENABLED=false` to establish a same-region primary-only baseline. Set it to `true` and redeploy to turn on the already configured reader. Check the admin health response and compare matched periods by route, status and first/warm invocation. Track p50, p95, p99 and error rate against targets of 300 ms for simple endpoints, 500 ms for lists and 800 ms for dashboards. Observe replica usage, lag, fallbacks and HTTP 503s in addition to latency. Production credentials stay inside Vercel.
5. Each completed request emits an `API timing` event with duration, handler setup, acquisition, SQL, authorization and JSON times, slow SQL count (250 ms threshold), maximum SQL time, query counts by target, pool snapshots, replica failures, lag bytes, fallback attempts and rejected fallbacks. Timers can overlap. SQL includes transport. Provider scheduling before entry and delivery to the browser are outside the server total. Per-route `API latency window` events contain warm-instance percentiles and error counts/rates, flushed by the next request after a minute. Use the individual request events for fleet-wide percentiles. Process-wide event-loop stalls exceeding 100 ms emit a separate warning.
6. To roll back routing, set `READ_REPLICA_ENABLED=false` in the affected Vercel environment and redeploy. Verify that the admin health endpoint reports `disabled` and routed requests log zero replica queries. For immediate release rollback, restore the preceding verified Vercel deployment. For Docker, restore the previous API, worker and frontend images together. There is no database rollback for this release.

## Remaining bottlenecks and limits

This audit did not deploy the candidate or modify production data. The hosted read-replica connection was available only in Vercel. The application falls back if the hosted reader cannot prove its branch and replay state. Sustained write traffic can also increase fallbacks because each routed read checks a current primary WAL position. Authenticated production p50/p95, peak pool occupancy, long-term connection leakage, cold starts and event-loop stalls require observations after release. The live read-only snapshot covers the configured Neon database at the time of this audit. Workstation-to-Neon timings measure a different path from Vercel-to-Neon.

Board totals still require reading the matching scoped tasks. Broad text searches and deep offset pages cost more as the dataset grows. Grouped report previews still compute their groups before slicing the requested page. Large exports also format data in the request process. Login, logout, task transitions and some maintenance flows await configured Telegram delivery with a three-second timeout. These paths can still exhibit slow responses independently of database latency.

## Files changed

- `.env.example`
- `PERFORMANCE-AUDIT.md`
- `README.md`
- `api/handler.js`
- `backend/.env.example`
- `backend/src/app.ts`
- `backend/src/config/database.ts`
- `backend/src/config/index.ts`
- `backend/src/config/performance.ts`
- `backend/src/config/read-routing.ts`
- `backend/src/config/tables.ts`
- `backend/src/controllers/api.ts`
- `backend/src/jobs/maintenance.ts`
- `backend/src/jobs/worker.ts`
- `backend/src/middleware/auth.ts`
- `backend/src/modules/audit/controller.ts`
- `backend/src/modules/dashboards/controller.ts`
- `backend/src/modules/departments/controller.ts`
- `backend/src/modules/kpis/aggregates.ts`
- `backend/src/modules/kpis/positions.ts`
- `backend/src/modules/notifications/controller.ts`
- `backend/src/modules/reports/controller.ts`
- `backend/src/modules/reports/data.ts`
- `backend/src/modules/reports/openapi.ts`
- `backend/src/modules/roles/access.ts`
- `backend/src/modules/tasks/controller.ts`
- `backend/src/modules/tasks/uploads.ts`
- `backend/src/modules/users/controller.ts`
- `backend/src/repositories/tasks.ts`
- `backend/src/routes/index.ts`
- `backend/src/server.ts`
- `backend/src/services/auth.ts`
- `backend/src/services/kpis.ts`
- `backend/src/services/sessions.ts`
- `backend/src/sockets/index.ts`
- `backend/src/types/express.d.ts`
- `backend/tests/api.test.ts`
- `backend/tests/read-routing.test.ts`
- `compose.neon.yaml`
- `frontend/src/App.tsx`
- `frontend/src/SessionGate.tsx`
- `frontend/src/api.ts`
- `frontend/src/components/ListControls.tsx`
- `frontend/src/components/ReportExplorer.tsx`
- `frontend/src/components/TaskBoard.tsx`
- `frontend/src/main.tsx`
- `frontend/src/queryUpdates.ts`
- `ops/benchmark-api.mjs`
- `ops/profile-database.mjs`
- `ops/test-integration.mjs`
- `vercel.json`
