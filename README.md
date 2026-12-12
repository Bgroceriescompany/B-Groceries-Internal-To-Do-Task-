# B’GROCERIES Performance & Accountability

A React.js + TypeScript frontend connected to a FastAPI REST API, PostgreSQL, Psycopg and Redis. All dashboard figures come from stored task records. The only bootstrap data is the Operations department and an administrator; business records start empty.

Go to [How to use the system](#how-to-use-the-system) for account setup, the task and approval workflow, KPI tracking, and reports.

## Run the backend locally

See the [backend README](backend/README.md) for configuration, API endpoints, Redis workers, and troubleshooting. Run these commands from the repository root. Install Python 3.11 or newer, Node.js 24 or 26, and PostgreSQL 18 for the Windows local setup:

```powershell
npm ci
npm run setup:local
npm run dev:backend
```

`setup:local` starts the isolated development PostgreSQL cluster, installs Python dependencies, applies migrations, and seeds the administrator. It preserves existing environment files and passwords. Read `SEED_EMAIL` and `SEED_PASSWORD` in `backend/.env` to sign in. API: http://localhost:4000; health: http://localhost:4000/health; API docs: http://localhost:4000/api/docs.

In a second terminal, run `npm run dev:frontend` and open http://localhost:5173. The frontend already proxies requests to the backend. If you already have PostgreSQL running on another machine or use macOS/Linux, run `npm run setup:backend` to create `backend/.env`, edit its `DATABASE_URL`, then rerun that command. Setup applies migrations to the configured database; use a development database.

## Run with Docker

Install Docker Desktop with Linux containers. From this directory:

```powershell
node ops/init-env.mjs
# Skip the command above if .env already exists.
docker compose up -d --build
```

Open http://localhost:8080. Sign in with `SEED_EMAIL` and `SEED_PASSWORD` from the root `.env`. The credentials are randomly generated; there is no shared default password. This workspace has already been initialized. Seeding is idempotent and never overwrites an existing password. Change the password through Settings after first sign-in; changing the environment seed password alone does not reset an existing account.

API documentation: http://localhost:8080/api/docs. OpenAPI JSON: http://localhost:8080/api/openapi.json.

```powershell
docker compose ps
docker compose logs --tail 100 api worker
docker compose down
```

`down` preserves database, Redis and attachment volumes. Never use `down -v` on a deployment whose records must be retained.

## Use Supabase PostgreSQL

Use a fresh Supabase project for a new installation. The API connects to Supabase over PostgreSQL, and the migration runner creates its tables in the dedicated `bgroceries` schema. Redis, authentication, and attachment storage continue to run through this application. The schema should stay outside the Supabase Data API's exposed schemas. See the [Supabase Prisma setup guide](https://supabase.com/docs/guides/database/prisma).

1. In the Supabase project dashboard, select **Connect → Session pooler**. Use the PostgreSQL URL on port 5432. The session pooler supports IPv4, including hosts that cannot reach the direct IPv6 endpoint. See [Supabase connection options](https://supabase.com/docs/guides/database/connecting-to-postgres).
2. Run `.\ops\configure-supabase.ps1` in PowerShell. Paste the URL with its password placeholder intact, then enter your database password at the masked prompt. The script saves the connection in the root `.env`. For manual setup, URL-encode the password and save the entry in this format:

   ```dotenv
   SUPABASE_DATABASE_URL="postgresql://postgres.PROJECT_REF:ENCODED_PASSWORD@POOLER_HOST:5432/postgres?sslmode=verify-full&schema=bgroceries"
   ```

   If the endpoint requires a project CA certificate, download it from **Database Settings → SSL Configuration**, save it as `ops/certs/supabase-ca.crt`, and append `&sslrootcert=/run/bgroceries-certs/supabase-ca.crt` to the URL. See [Supabase SSL settings](https://supabase.com/docs/guides/platform/ssl-enforcement).

3. Start the Supabase configuration from the repository directory:

   ```powershell
   docker compose -f compose.yaml -f compose.supabase.yaml up -d --build
   docker compose -f compose.yaml -f compose.supabase.yaml ps -a
   ```

   The migrate service applies SQL migrations and seeds the Operations department and administrator. That service should exit with code 0. Open [the local app](http://localhost:8080/) and sign in with `SEED_EMAIL` and `SEED_PASSWORD` from the root `.env`.

This setup starts with fresh application records. Previous accounts, tasks, and approvals stay in the local PostgreSQL volume. To return to those records, run `docker compose up -d` without the Supabase override. The override leaves the local backup service out of the Supabase configuration. Database backups are managed through the Supabase project, while uploaded files remain in the Docker uploads volume and need a separate backup.

## Use Neon PostgreSQL

### Run FastAPI locally against existing Neon data

1. In Neon, open **Connect**, select the branch, database, and owner role, and turn off **Connection pooling**. Copy the direct connection URL.
2. Replace `DATABASE_URL` in `backend/.env` with that URL. Set `sslmode=verify-full`, add `schema=bgroceries`, and keep any other parameters Neon provides.

   ```dotenv
   DATABASE_URL="postgresql://ROLE:PASSWORD@ep-EXAMPLE.REGION.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require&schema=bgroceries"
   ```

3. From the repository root on Windows, install the Python dependencies and start FastAPI.

   ```powershell
   py -3 -m venv backend/.venv
   .\backend\.venv\Scripts\python.exe -m pip install -r requirements.txt
   .\backend\.venv\Scripts\python.exe backend\serve.py
   ```

4. Check `http://127.0.0.1:4000/api/health` for `{"status":"ok"}`. Start the frontend in a second terminal with `npm ci` and `npm run dev:frontend`, then sign in at `http://localhost:5173` using an existing account. Creates and edits in the app affect the selected Neon branch.

For an existing database, start the app with its current schema and accounts. For an empty branch that you intend to initialize, run `python backend/manage.py setup --provider neon` with the backend virtual environment active. That command applies migrations and seeds the initial administrator. If the health check passes but login fails after a connection change, verify the selected Neon branch, database, and `schema=bgroceries`. A shell-level `DATABASE_URL` takes precedence over `backend/.env`.

### Deploy FastAPI on Ubuntu with systemd

These steps assume the repository is checked out at `/opt/bgroceries` and owned by an unprivileged deployment account. Substitute your paths, Linux user, and hostname in the examples.

1. Install Python and create the project virtual environment.

   ```bash
   sudo apt update
   sudo apt install python3 python3-venv ca-certificates nginx
   cd /opt/bgroceries
   python3 -m venv backend/.venv
   backend/.venv/bin/python -m pip install -r requirements.txt
   install -m 600 backend/.env.example backend/.env  # First installation only
   ```

2. Edit `/opt/bgroceries/backend/.env` on the server. Set `DATABASE_URL` to the direct Neon URL from the local example above. Generate a strong `JWT_SECRET` (keep the existing production secret if replacing a running backend). Set the following server options, using the browser's exact HTTPS origin for `CORS_ORIGINS`.

   ```dotenv
   HOST=127.0.0.1
   PORT=4000
   NODE_ENV=production
   CORS_ORIGINS=https://kpi.example.com
   LOCAL_DUE_REMINDERS=0
   READ_REPLICA_ENABLED=false
   ```

3. Create `/etc/systemd/system/bgroceries-api.service`. Replace `deploy` with the account that owns the checkout and can read `backend/.env` and write `backend/uploads`.

   ```ini
   [Unit]
   Description=Bgroceries FastAPI
   Wants=network-online.target
   After=network-online.target

   [Service]
   User=deploy
   WorkingDirectory=/opt/bgroceries/backend
   ExecStart=/opt/bgroceries/backend/.venv/bin/python /opt/bgroceries/backend/serve.py
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=multi-user.target
   ```

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now bgroceries-api
   curl --fail http://127.0.0.1:4000/api/health
   sudo journalctl -u bgroceries-api -n 50 --no-pager
   ```

4. For Cloudflare Tunnel or ngrok, continue with [Share the app through a tunnel](#share-the-app-through-a-tunnel). For an existing HTTPS reverse proxy, expose `/api/` and `/socket.io/` on the frontend's origin. The browser uses relative URLs and the refresh cookie requires HTTPS in production. If you serve the React build from Ubuntu, build it with `npm ci` and `npm run build -w frontend` using the Node version specified in `package.json`, and point Nginx to `frontend/dist`. Add these directives inside the HTTPS server block.

   ```nginx
   root /opt/bgroceries/frontend/dist;
   client_max_body_size 11m;

   location /api/ {
       proxy_pass http://127.0.0.1:4000;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
   }

   location /socket.io/ {
       proxy_pass http://127.0.0.1:4000;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 75s;
   }

   location / {
       try_files $uri $uri/ /index.html;
   }
   ```

   Check the proxy with `sudo nginx -t`, reload it with `sudo systemctl reload nginx`, and open `https://kpi.example.com/api/health`. After editing the environment file, run `sudo systemctl restart bgroceries-api`.

### Share the app through a tunnel

Complete steps 1–3 of the Ubuntu setup first. The tunnel handles public HTTPS and points to Nginx at `127.0.0.1:8080`. Nginx serves React and forwards API and WebSocket traffic to FastAPI at `127.0.0.1:4000`. Keep both listeners on loopback and share the tunnel's HTTPS URL.

From `/opt/bgroceries`, use the Node version in `package.json` to build the frontend and enable the loopback Nginx site.

```bash
npm ci
npm run build -w frontend
sudo install -m 644 ops/ubuntu/nginx-tunnel.conf /etc/nginx/sites-available/bgroceries-tunnel
sudo ln -s /etc/nginx/sites-available/bgroceries-tunnel /etc/nginx/sites-enabled/bgroceries-tunnel
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
curl -fsS http://127.0.0.1:8080/ -o /dev/null
curl -fsS http://127.0.0.1:8080/api/health
```

In `backend/.env`, set `CORS_ORIGINS` to the exact HTTPS hostname from the provider you use, then run `sudo systemctl restart bgroceries-api`. If you deliberately run both providers, use distinct DNS names and comma-separate the allowed origins, for example `CORS_ORIGINS=https://kpi.example.com,https://kpi-ngrok.example.com`.

#### Cloudflare Tunnel with your domain

1. Add the domain to Cloudflare DNS and [install cloudflared on Ubuntu](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/). Run `cloudflared tunnel login`, authorize the DNS zone in the browser, then run `cloudflared tunnel create bgroceries`.
2. Install the config template, substituting the tunnel UUID from the create command and your public hostname. Copy the generated JSON credential to the exact path in the config.

   ```bash
   tunnel_id='REPLACE_WITH_TUNNEL_UUID'
   sudo install -d -m 700 /etc/cloudflared
   sudo install -m 600 ops/ubuntu/cloudflared.example.yml /etc/cloudflared/config.yml
   sudo install -m 600 "$HOME/.cloudflared/${tunnel_id}.json" "/etc/cloudflared/${tunnel_id}.json"
   sudoedit /etc/cloudflared/config.yml
   ```

3. Create the DNS route with your hostname, validate the ingress rules, and install the service. [Cloudflare Linux service reference](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/as-a-service/linux/)

   ```bash
   cloudflared tunnel route dns bgroceries kpi.example.com
   sudo cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate
   sudo cloudflared --config /etc/cloudflared/config.yml service install
   sudo systemctl enable --now cloudflared
   curl -fsS https://kpi.example.com/api/health
   ```

#### ngrok with an assigned or custom domain

1. [Install the ngrok agent for Linux](https://ngrok.com/download/linux). Use the assigned HTTPS domain shown in your ngrok dashboard, or add your own subdomain if your plan supports custom domains. For a custom domain, create the CNAME record ngrok supplies and wait for ngrok to issue its TLS certificate. [ngrok custom domain setup](https://ngrok.com/docs/gateway/domains/custom-domains)
2. Install the config template and edit the deployed copy. Replace `REPLACE_WITH_NGROK_AUTHTOKEN` with the token from your dashboard and replace the endpoint URL with your actual HTTPS URL.

   ```bash
   sudo install -d -m 700 /etc/ngrok
   sudo install -m 600 ops/ubuntu/ngrok.example.yml /etc/ngrok/ngrok.yml
   sudoedit /etc/ngrok/ngrok.yml
   sudo ngrok config check --config /etc/ngrok/ngrok.yml
   sudo ngrok service install --config /etc/ngrok/ngrok.yml
   sudo ngrok service start
   curl -fsS https://kpi-ngrok.example.com/api/health
   ```

Open the selected HTTPS URL in a browser, sign in with an existing account, and reload to verify session refresh. For a `502`, check the three hops in order with `curl -fsS http://127.0.0.1:4000/api/health`, `curl -fsS http://127.0.0.1:8080/api/health`, and the public health URL. If sign-in returns `403 Origin is not allowed`, check that `CORS_ORIGINS` matches the browser URL's scheme and hostname.

### Docker Compose

1. Open your Neon project and select **Connect**. Pick the branch, database, and owner role you want for the app, then turn off **Connection pooling** to copy the direct PostgreSQL URL.
2. Save the full URL as `NEON_DATABASE_URL` in the root `.env`. Set `sslmode=verify-full`, add `schema=bgroceries`, and keep any other query parameters Neon provides. Keep this URL on the backend host.

   ```dotenv
   NEON_DATABASE_URL="postgresql://ROLE:PASSWORD@ep-EXAMPLE.REGION.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require&schema=bgroceries"
   ```

3. Verify the connection and start the stack.

   ```powershell
   docker compose -f compose.yaml -f compose.neon.yaml up -d --build
   ```

   The migration container checks the Neon connection, applies SQL migrations, and seeds the initial administrator and Operations department. Sign in using `SEED_EMAIL` and `SEED_PASSWORD` from the root `.env`.

The Neon override uses the branch and schema in `NEON_DATABASE_URL`. Attachment files stored on disk stay in the existing Docker uploads volume.

## Frontend and backend

### Loading performance

The sign-in page loads independently of the workspace, form libraries, and charts. Workspace code is prefetched when the sign-in form receives focus; chart code loads only when the dashboard renders. The login background uses an optimized WebP, while the original PNG is retained. Overview and Performance reuse the same cached statistics, search requests are debounced and cancellable, and updates refresh related data rather than every query.

The API reads only the fields needed for dashboard KPIs, runs independent dashboard/notification queries concurrently, and loads Excel/PDF libraries only when exporting. Docker's Nginx enables gzip and long-lived caching for hashed assets; HTML is revalidated and authenticated API responses remain uncached. JWT and inactivity checks still run on authenticated requests.

On 26 November 2026, three uncached production-build browser runs at 400 kB/s, 80 ms latency, and 4x CPU slowdown showed median sign-in readiness improving from **3.74 s to 2.14 s**. Initial JavaScript decreased from **1.09 MB to 0.42 MB** (uncompressed resource sizes); the login background decreased from **2.65 MB to 0.28 MB**. These are controlled local measurements, not a guarantee of hosted network or database response times. Rebuild and redeploy to apply these changes to a hosted installation.

- React.js, TypeScript, Vite, Tailwind CSS, a shadcn-style Radix/CVA Button, Lucide icons, TanStack Query, Zustand, React Hook Form + Zod, Recharts, i18next and Axios.
- Python 3.11+, FastAPI, Psycopg, PostgreSQL 18, the Python BullMQ worker and Redis 8.
- Argon2id password hashes, 5-minute session-bound JWT access tokens, an 8-hour absolute session limit, hashed refresh tokens, atomic rotation and family revocation on reuse. Each authenticated request checks the live session and credential version; logout revokes access immediately. Access tokens stay in browser memory; refresh tokens use an HttpOnly, SameSite=Strict cookie and Secure in production.
- Role checks and database query scopes are enforced by the API. Sensitive actions use transactions with audit entries. Files are size-limited PDF/PNG/JPEG uploads, checked against magic bytes, stored under generated names and downloaded through authenticated, scoped endpoints.
- Helmet, explicit CORS allowlist, request validation, bounded pagination and rate limiting, centralized errors, Pino logs with credential redaction, Swagger/OpenAPI and authenticated Socket.IO rooms.
- PDF exports embed Noto Sans Khmer; Excel and CSV also preserve Khmer text. Reports are limited to 10,000 permitted records per download. CSV values that could trigger spreadsheet formulas are escaped.

The FastAPI backend lives in `backend/src/`. The app and route registration are in `routes/api.py`, environment configuration is in `config/settings.py`, and database access is in `repositories/`. The Python migration and seed commands in `backend/manage.py` use the SQL migrations in `backend/prisma/migrations/`. The API and background worker are separate processes. Nginx serves the compiled frontend and proxies `/api` and `/socket.io`.

## How to use the system

The day-to-day flow is **set up departments and people → assign work → submit for review → approve or request changes → track KPIs and export reports**.

### 1. Set up your team

1. Sign in as an administrator. Open **Departments → Add department** to create the departments you need.
2. Open **Team members → Add team member**. Enter the person's name, email, job position, department, and access role. The job position is their work title, such as Cashier. The access role determines what they can do in the system.
3. Save and share the generated temporary password privately with the new team member. The creation dialog displays it once.
4. The team member signs in with their email and temporary password. They enter the temporary password again, choose and confirm a new password of at least 12 characters, then sign in with the new password.
5. Use **Team members → Manage roles** to choose which modules directors, managers, and employees can open. Use the member's action buttons to edit their position, department, or role, or to enable or disable access. Team members shows the job position beneath each person's name and the access role in its own column.

| Access role            | Typical responsibilities                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Administrator**      | Manage accounts, module access, and departments. Assign and review tasks across the organization. Access reports and the audit log. |
| **Director**           | Manage departments and assign or review tasks across the organization. Use reports and the audit log where enabled.                 |
| **Department Manager** | Assign and review work for their department. See their department's records.                                                        |
| **Employee**           | Start and submit their own assigned tasks. View their own task records and KPIs through enabled modules.                            |

In **Team members → Manage roles**, choose **Hidden**, **View**, or **Modify**, then save. Hidden removes a module from navigation and blocks its API and report source. View opens the module. Modify enables its supported actions within the person's existing record scope. For example, it can allow department renaming or editing a team member's job position. Only administrators can change account access. Analytics and report modules have viewing and export actions. Administrators retain full access.

Open a department card to see its total, active, and inactive headcounts. In **Tasks**, the table and board initially show all open tasks and tasks approved in the past seven days. Choose **All time** to reopen older work. The weekly change affects the displayed list only. Task records, review history, attachments, and report exports remain available. On **Overview**, select Total tasks, Completed, Awaiting review, or Overdue to open the matching all-time task list.

### 2. Create and assign a task

1. Open **Tasks → Create task**. Enter a title and describe what the assignee should deliver.
2. Choose the department and an active assignee in that department. Set the due date, priority, and KPI weight. For repeating work, enter the recurrence interval in days.
3. Save. The task starts in **To do** and the assignee receives an in-app notification. An unread indicator appears in navigation when the user has unread notices. The **Notifications** page lists notices and lets users mark them read.

### 3. Complete and submit assigned work

1. Open **Tasks** and choose **Table** for a searchable list or **Board** to see cards grouped by status. Search by task title in either view. The table also offers status filters.
2. Select the task. The popup shows the description, assignee, department, deadline, priority, KPI weight, attachments, review decisions, and history.
3. Select **Start work** to move it to **In progress**. Attach supporting files if needed. Accepted files are PDF, PNG, and JPEG up to 10 MB each.
4. Select **Submit for review**. The task moves to **In review**, and the system notifies other active administrators and directors, along with active managers in that department.

### 4. Review work and find past approvals

1. Open **Approvals → In review**. Select the task, check the work and evidence, and enter a comment when useful. Reviewers can also open the task from **Tasks → Board → In review**.
2. Select **Approve** to complete the task or **Request changes** to send it back. A manager, director, or administrator must review another person's work within their allowed scope. The system records the reviewer, decision, time, and any comment, and notifies the assignee.
3. After **Changes requested**, the assignee opens the task, checks the review comment, starts work again, and resubmits for review.
4. To find completed work later, open **Approvals → Approved**, search by task title, and reopen the task to see its decisions, attachments, and history. Use **Changes requested** to find tasks currently awaiting corrections.

| Task status           | What happens next                                               |
| --------------------- | --------------------------------------------------------------- |
| **To do**             | The assignee starts work.                                       |
| **In progress**       | The assignee submits work for review.                           |
| **In review**         | An independent reviewer approves or requests changes.           |
| **Changes requested** | The assignee revises and resubmits.                             |
| **Approved**          | The task counts as complete and remains available in Approvals. |

For recurring tasks, the worker creates the next occurrence after approval. Its due date is the recurrence interval after the later of the original due date and the approval time.

### 5. Track performance and export reports

- **Overview** summarizes visible work, deadlines, statuses, and department performance.
- **Performance → KPI by position** groups visible work by employees' current job titles. Existing accounts without a title appear under **Position unassigned**.
- **Performance → My KPI** shows the signed-in user's assigned workload, approvals, overdue tasks, on-time rate, and weighted score. Performance also includes an employee breakdown.
- **Departments** summarizes staffing and task results for visible departments.
- **Reports** lets you select a module and export **PDF**, **XLSX**, or **CSV**. In the Tasks report, choose an assignee to see their all-time task summary and export their task details. Available sources include Overview, Tasks, Approvals, Performance, KPI by position, My KPI, Departments, Team members, Notifications, and Audit log. Administrators can also export role permissions. Reports require access to the selected module.
- **Audit log** shows recorded account and task activity for administrators and directors with access.

| KPI                    | Calculation                                                              |
| ---------------------- | ------------------------------------------------------------------------ |
| **Completion rate**    | Approved tasks ÷ all visible tasks × 100                                 |
| **On-time completion** | Tasks approved by their deadline ÷ all approved tasks × 100              |
| **Weighted score**     | Total weight of approved tasks ÷ total weight of all visible tasks × 100 |
| **Overdue**            | Tasks past their deadline that are still awaiting completion             |

Rates round to whole percentages. A calculation with a zero denominator returns 0%. The approval timestamp determines whether a completed task was on time.

### 6. Personalize your workspace

Open **Settings** to select **Header** or **Sidebar** navigation, choose **Light** or **Dark**, or change your password. Use **EN / ខ្មែរ** in the navigation controls to switch between English and Khmer. Layout, appearance, and language preferences are stored in the current browser.

### 7. Set automatic logout

Open **Settings → Automatic logout** and select **1 minute**, **3 minutes**, **5 minutes**, or **15 minutes**. The default is **15 minutes**. This preference is saved to your account and applies to your sessions. Mouse, keyboard, touch, and scroll activity keep the current session active. Background polling, token refresh, and socket traffic do not reset inactivity. Refreshing or reopening the page cannot revive an expired session.

At timeout the app clears the signed-in view and cached data, then returns to sign-in. The server rejects expired sessions even if a browser is suspended or offline. Tabs sharing the same browser session synchronize activity and logout. The server also requires a new sign-in after 8 hours even when you remain active.

The security upgrade includes database migrations and intentionally invalidates existing sessions. After updating, apply migrations and restart the backend; users must sign in again. JWTs issued before this upgrade are rejected because they have no session binding.

## Scheduled work and email

The BullMQ worker schedules maintenance every minute. It marks due-soon (within 24 hours) and overdue notifications with transactional claims, creates recurring tasks under a unique parent constraint, and sends pending notifications through SMTP if configured. Failed jobs retry with exponential backoff. Real-time API assignment/review notifications use private Socket.IO rooms; scheduled notifications are also picked up by the UI's 30-second polling.

Set `SMTP_HOST`, `SMTP_PORT`, optional `SMTP_USER`/`SMTP_PASSWORD`, and `MAIL_FROM` in `.env`, then recreate the worker. Without an SMTP host, in-app notifications still work. Email delivery is at least once: a crash after SMTP acceptance and before database acknowledgement can produce a duplicate. Real SMTP delivery requires your provider and credentials and is not covered by the automated tests.

### Telegram alerts

Create a bot with BotFather and give it access to the destination chat. Use a chat whose members can see employee names and task titles. For a private conversation, send the bot `/start` first. [Telegram bot setup guide](https://core.telegram.org/bots/tutorial)

Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in `backend/.env` for local npm development, the root `.env` for Docker Compose, or the server environment variables for Vercel. Restart the API and any maintenance worker after changing these values. Telegram delivery is enabled when both fields are set.

Successful sign-ins, explicit sign-outs, new assignments, and task moves to In Progress, In Review, Changes requested, or Completed send a **New** alert. A Changes requested alert includes the reviewer's comment when supplied. Creating the next occurrence of a recurring task sends a **Repeat** alert when maintenance is running. Each message includes the name, event or task status, and Phnom Penh time. Task alerts also show the task title and who assigned it. Telegram delivery failures are logged and the app still completes the requested action.

Unfinished tasks send a **Due soon** alert when a reminder check finds them within 24 hours of the deadline, and an **Overdue** alert when a check finds them past the deadline. Each reminder is sent once per task and includes the deadline. The maintenance worker or Vercel Cron runs these checks. When running just the backend locally, set `LOCAL_DUE_REMINDERS=1` in `backend/.env` and restart it to check every minute.

## Development and tests

Use Node.js 26 for parity with Docker. The machine's preinstalled Node 24 can compile the project, but the container runtime is the requested Active LTS. Release schedule: https://github.com/nodejs/Release/blob/main/schedule.json.

```powershell
npm ci
# On first use, this creates backend/.env and exits with configuration instructions.
npm run setup:backend
# Configure DATABASE_URL in backend/.env, then rerun:
npm run setup:backend
npm run dev
# In another terminal:
npm run dev:frontend
# With Redis configured, in another terminal:
npm run worker -w backend
```

For Windows machines with PostgreSQL 18 installed, `node ops/local-db.mjs` creates an isolated cluster under ignored `.local/`, bound to 127.0.0.1:55432. It creates development and test databases and writes `backend/.env` only if absent. It does not modify an existing PostgreSQL service or its databases. `PG_BIN` can point to another installation. This local backend environment is independent of the root Docker environment and may have different generated credentials.

```powershell
npm run build
npm test
npm run test:integration
npm audit
```

`npm test` runs pure KPI tests and explicitly skips database tests unless enabled. `npm run test:integration` loads `backend/.env`, applies migrations to the separate `bgroceries_test` database, then runs the full suite. The test database must already exist; the Windows helper creates it. Integration tests refuse database names without a `_test` suffix and clean up only records created by that run. Coverage includes authentication, validation, origin rejection, RBAC, tenant isolation, transitions, approvals, KPI results, exports, upload authorization, refresh reuse, deactivation, scheduled-job idempotence and authenticated Socket.IO delivery.

## Production HTTPS

Point DNS at the deployment host. In `.env`, set `APP_DOMAIN` to the real hostname, `CORS_ORIGINS=https://your-domain`, and `NODE_ENV=production`. Use strong generated secrets and configure SMTP as needed.

```powershell
docker compose --profile production up -d --build
```

Caddy obtains and renews HTTPS certificates on ports 80/443 and proxies to Nginx. PostgreSQL, Redis and the API are reachable only on the Compose network; the development frontend port is bound to loopback. Back up `.env` through your secret-management process. The production HTTPS path requires a real domain and has not been verified against public DNS in this workspace.

## Deploy the frontend and FastAPI backend on Vercel

Import the GitHub repository into one Vercel project. Keep **Root Directory** at the repository root and use the install, build, and output settings from `vercel.json`. The root package declares the supported Node versions. Vercel serves the React frontend and the FastAPI backend at `/api` on the same HTTPS domain.

Use the company's Vercel team for this internal app. Vercel Hobby is for personal, non-commercial use and does not support importing Git organization repositories. See [Vercel plan limits](https://vercel.com/docs/limits) and the [Hobby plan terms](https://vercel.com/docs/plans/hobby).

Add these variables in **Vercel → Settings → Environment Variables** for **Production** before deploying:

| Variable        | Value                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`  | The direct Neon URL from local `NEON_DATABASE_URL`, including `sslmode=verify-full` and `schema=bgroceries`                                      |
| `JWT_SECRET`    | A random server-only value of at least 32 characters                                                                                             |
| `SEED_EMAIL`    | The email of the initial administrator. Use the current administrator's email if you are reusing the same Neon database.                         |
| `SEED_PASSWORD` | The initial administrator password, at least 12 characters. Seeding preserves existing passwords.                                                |
| `CRON_SECRET`   | An independent random server-only value of at least 16 characters                                                                                |
| `CORS_ORIGINS`  | Add your exact HTTPS custom domain if you use one. Vercel's generated production and deployment URLs are read from system environment variables. |

Keep **Automatically expose System Environment Variables** enabled. Remove any old `VITE_BACKEND_ORIGIN` project setting from the earlier split deployment. Use separate database credentials for any preview environment and apply migrations to that database before testing the API there. Production Git pushes build both workspaces, apply pending SQL migrations, seed the initial administrator, and deploy the app. See [Vercel environment variables](https://vercel.com/docs/environment-variables).

If sign-in returns **403: Origin is not allowed**, set `CORS_ORIGINS` in Vercel's **Production** environment to your exact site origin, without a path, then redeploy. For this installation use `https://frontend-gamma-one-56.vercel.app` (no trailing slash). Separate additional trusted origins with commas. Do not use `*` or allow every `vercel.app` site. The Vercel API handler also accepts HTTPS requests whose browser Origin exactly matches that request's Host, so production aliases, custom domains, and preview URLs work without depending on a single generated URL. Forwarded-host headers do not grant access; external origins still require explicit configuration. Both CORS and write-request validation use the same policy.

After the first deploy, open the deployment URL. Sign in, reload to check session refresh, open Tasks, and try an attachment upload and download. Attachments uploaded on Vercel persist in Neon. The upload limit is 4 MB per file on Vercel. Files saved to the original Docker volume require a separate transfer to be available on Vercel.

The Vercel frontend polls for notifications about every 15 seconds while open. A daily Vercel Cron job runs due-date reminders, recurring-task creation, and optional SMTP delivery at 00:00 UTC. Stop the local Docker worker if it is using the same production database so it does not run the same maintenance jobs alongside Vercel. See [Vercel Cron Jobs](https://vercel.com/docs/cron-jobs) and [Vercel Functions limits](https://vercel.com/docs/functions/limitations).

## Backup and recovery

The backup service writes a PostgreSQL custom-format dump and a matching attachment archive to ignored `backups/` at startup and every 24 hours, retaining 14 days. The Redis queue uses append-only persistence; recurring schedulers are registered idempotently when the worker starts. Copy backups off the host and monitor backup logs. Local copies alone do not protect against host loss.

To restore, stop writers (`api` and `worker`) and take a fresh safety backup. Restore into a **new empty database** first, verify it, and then change `POSTGRES_DB`/`DATABASE_URL` to point at it. Do not overwrite the only copy of live records. Example commands below use a fresh database named `bgroceries_recovered`:

```powershell
docker compose stop api worker
docker compose exec postgres sh -c 'createdb -U "$POSTGRES_USER" bgroceries_recovered'
# Replace the filename below with the selected dump.
docker compose cp ./backups/database-TIMESTAMP.dump postgres:/tmp/recovery.dump
docker compose exec postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d bgroceries_recovered --no-owner --exit-on-error /tmp/recovery.dump'
```

For a recovery rehearsal, restore attachments to a separate fresh Docker volume from the matching `uploads-TIMESTAMP.tar.gz` and mount it at `/app/backend/uploads`. Attachments use generated relative paths, so they are portable. Update Compose to select the recovered database and attachment volume, start `api`/`worker`/`frontend`, verify sign-in, task counts, file downloads and reports, then route traffic to the verified recovery. Preserve the original database and volume until the recovery has been accepted. Backups of database and uploads are taken consecutively; pause writers when a strict point-in-time pair is needed. See `ops/backup.sh` for retention and scheduling.

## Verification boundaries

Automated tests exercise actual PostgreSQL records. The backend Docker image runs Python 3.13. The frontend build uses TypeScript and Vite. Live SMTP delivery and public-domain HTTPS require deployment-specific configuration. The business rules in the user guide describe the current implementation. No external integration or business KPI source beyond task records was supplied.

For the running Docker stack, `npm run test:docker` creates a separate `bgroceries_test` database, applies migrations, and runs the same full suite inside the Python API container.

## Previous verification (21 November 2026)

- TypeScript backend and Vite frontend builds passed locally and in Docker.
- The Docker suite passed all 25 tests on Node 26, including PostgreSQL integration tests and Socket.IO delivery.
- Dependency audit reported zero known vulnerabilities at installation time (21 November 2026).
- API and database health checks passed. BullMQ completed maintenance jobs with no failed jobs at verification.
- A fresh database dump was restored into the separate `bgroceries_recovery_check_20261121` database and the bootstrap administrator record verified. The running application database was not replaced.
- Browser checks verified sign-in, authenticated task forms and Khmer/English switching.

## Database routing on Vercel

Use the existing server-side `DATABASE_URL` for the primary and `DATABASE_READ_URL` for the read-only endpoint of the same Neon branch and database. The presence of the replica URL enables eligible reads unless `READ_REPLICA_ENABLED=false` is set. A deployment with only the primary URL continues to use the primary. Set the flag separately for Preview and Production.

An authenticated administrator can check both computes at `GET /api/health/database`. The public `GET /api/health` checks primary connectivity. Clients can request immediate primary reads with `X-Read-Consistency: primary`. Authentication, authorization and business writes always use the primary.

After changing a Vercel environment variable, redeploy for it to take effect. Use the existing production deployment as the rollback target if the entire release needs reverting. The [performance audit](PERFORMANCE-AUDIT.md) covers routing by module, benchmark results, fallback limits, tests and deployment verification.
