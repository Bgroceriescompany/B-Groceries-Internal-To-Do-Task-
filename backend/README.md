# B’GROCERIES backend

The API, PostgreSQL access, Socket.IO handlers, report generators and maintenance worker run in Python. The service uses FastAPI, Psycopg, Argon2 and BullMQ’s Python client. Run one Uvicorn worker per instance so socket rooms and login limits share the same process.

### Run with Python

From the repository root, create a virtual environment with Python 3.11+ and install the dependencies. Configure `backend/.env` using `backend/.env.example`. For an existing database the migration runner reads the existing migration history.

```powershell
py -3 -m venv backend/.venv
backend/.venv/Scripts/python -m pip install -r requirements.txt
backend/.venv/Scripts/python backend/manage.py setup
backend/.venv/Scripts/python backend/serve.py
```

Use `backend/.venv/bin/python` on Linux/macOS. Start the scheduled worker with the same interpreter and `backend/manage.py worker`. The npm shortcuts below support the combined frontend and backend development workflow.

Run the commands below from the **repository root**, one directory above this file.

## Cloud Tunnal 
use this command for link and config it with Cloudflare 
cloudflared tunnel --url http://127.0.0.1:4000 --no-autoupdate --protocol http2

## Requirements

- Python **3.11 or newer**. Setup creates `backend/.venv` and installs the API dependencies. Set `PYTHON` to select a specific interpreter.
- Node.js **24.x or 26.x**, matching the root package's supported versions, and npm.
- PostgreSQL. The Windows helper expects PostgreSQL **18** in `C:/Program Files/PostgreSQL/18/bin`; set `PG_BIN` if installed elsewhere.
- Redis for the separate scheduled-maintenance worker. The REST API and sign-in can run without the worker; recurring tasks, scheduled reminders, and queued email require it.

## Quick start on Windows

```powershell
npm ci
npm run setup:local
npm run dev:backend
```

`setup:local` starts an isolated PostgreSQL cluster in `.local/postgres` on `127.0.0.1:55432`, creates `bgroceries` and `bgroceries_test` databases, and creates `backend/.env` with random secrets if it is missing. It then installs Python dependencies, applies the checked-in migrations, and seeds an Operations department and administrator. Existing environment files, records, and administrator passwords are preserved.

For a different PostgreSQL installation path, set this before setup:

```powershell
$env:PG_BIN = 'C:/Program Files/PostgreSQL/18/bin'
npm run setup:local
```

Read `SEED_EMAIL` and `SEED_PASSWORD` in **backend/.env** to sign in. There is no shared default password. If the database already has the administrator, use that account's current password; changing `SEED_PASSWORD` does not reset it.

In a second terminal:

```powershell
npm run dev:frontend
```

Open **http://localhost:5173**. Vite proxies `/api` and `/socket.io` to port 4000.

## Use an existing development PostgreSQL database

This path also works on macOS and Linux. Create an empty development database first, then:

```powershell
npm ci
npm run setup:backend
```

On first use, setup creates `backend/.env` with generated JWT and administrator secrets, prints instructions, and exits without applying migrations. Edit its database URL:

```dotenv
DATABASE_URL=postgresql://USER:URL_ENCODED_PASSWORD@localhost:5432/bgroceries
```

URL-encode special characters in the database password. Rerun setup, then start the API:

```powershell
npm run setup:backend
npm run dev:backend
```

Setup installs Python dependencies, applies SQL migrations and seeds the administrator and stops if any step fails. Migrations affect the database selected by `DATABASE_URL`. Existing shell environment variables take precedence over `backend/.env`. The root `.env` is used by Docker Compose; local npm commands use **backend/.env**.

## Configuration

See [.env.example](.env.example) for the full template. Keep credentials out of Git.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string for the API, migrations, and seed. |
| `JWT_SECRET` | Random secret of at least 32 characters; setup generates it. |
| `PORT` | API port; defaults to `4000`. Update the Vite proxy if changed. |
| `CORS_ORIGINS` | Comma-separated browser origins; include `http://localhost:5173`. |
| `NODE_ENV` | Use `development` locally. Production authentication cookies require HTTPS. |
| `SEED_EMAIL`, `SEED_PASSWORD` | Initial administrator account; password must have at least 12 characters. |
| `REDIS_URL` | Worker connection; defaults to `redis://localhost:6379`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Optional email delivery configuration. |

Restart the relevant API or worker process after changing environment variables.

## Scheduled work

Start Redis locally or, with Docker Desktop running:

```powershell
docker run --name bgroceries-dev-redis -p 127.0.0.1:6379:6379 -d redis:8-alpine
```

For an existing container, use `docker start bgroceries-dev-redis`. With `REDIS_URL` pointing to that Redis instance, open another terminal:

```powershell
npm run dev:worker
```

The worker handles recurring tasks, due-date notifications, and optional SMTP delivery. Use one local worker for your development database.

## API and health checks

### JWT and inactivity sessions

Users can select a **1, 3, 5, or 15 minute** inactivity timeout in **Settings → Automatic logout**; the default is 15 minutes. The account preference is persisted in PostgreSQL. Access JWTs last 5 minutes, contain a session-family ID, unique token ID, and credential version, and require the expected algorithm, issuer, audience, purpose, and expiry. Every authenticated API request checks the live session. Sessions have an independent 8-hour absolute limit.

Only explicit `POST /api/auth/activity` calls renew inactivity. The frontend sends them in response to real mouse, keyboard, touch, or scroll events, with bounded throttling. Polls, refresh requests, sockets, page reloads, and background timers do not count as user activity. The browser clears authenticated state and cached queries after inactivity; the server enforces expiry independently. Tabs synchronize the same session's activity and logout, and supporting browsers serialize refresh-cookie rotation with Web Locks.

`GET /api/auth/session` returns the current inactivity and absolute deadlines. `PATCH /api/auth/session` accepts exactly `{ "idleTimeoutMinutes": 1 }`, `3`, `5`, or `15`. Logout revokes the stable session family so concurrent refresh requests cannot restore it. Password and access changes also revoke sessions; authenticated sockets are disconnected on logout and rechecked periodically. Tokens remain in memory and refresh cookies remain HttpOnly, SameSite=Strict, and Secure in production.

Apply migrations with `npm run migrate -w backend` and restart after upgrading. Existing sessions are invalidated by the migration, so everyone must sign in again. Use a random JWT secret, production HTTPS, and your exact allowed browser origins.

- Health: **http://localhost:4000/health**; returns `{"status":"ok"}` when PostgreSQL is reachable, or HTTP 503 when unavailable.
- Interactive Swagger documentation: **http://localhost:4000/api/docs**.
- OpenAPI document: **http://localhost:4000/api/openapi.json**.

```powershell
Invoke-RestMethod http://localhost:4000/health
```

Sign in with `POST /api/auth/login` using JSON `{ "email": "your-email", "password": "your-password" }`. Send the returned access token as `Authorization: Bearer <accessToken>` for authenticated routes. Browser clients should include cookies for session refresh; the existing frontend handles this.

| Routes | Purpose |
| --- | --- |
| `/api/auth/login`, `/refresh`, `/logout`, `/me`, `/password` | Authentication (all paths begin `/api/auth`). |
| `/api/users`, `/api/employees`, `/api/departments`, `/api/roles` | People, departments, and access policies. |
| `/api/tasks`, `/api/tasks/:id/status`, `/api/approvals`, `/api/assignment` | Task assignment, progress, and review. |
| `/api/tasks/:id/attachments`, `/api/attachments/:id` | Authorized attachment uploads and downloads. |
| `/api/dashboards`, `/api/kpis` | Dashboard figures and KPI results. |
| `/api/notifications`, `/api/audit`, `/api/reports/:format` | Notifications, audit history, and exports. |

Use Swagger for methods, payloads, and query parameters. Routes enforce authentication, module access, and role/department scopes.

## Build and test

```powershell
npm run build -w backend
npm run start -w backend
```

The backend build checks Python compilation. Stop the development API before starting a second API on the same port. Run `npm run build` to build both backend and frontend.

```powershell
npm test
npm run test:integration
```

`npm test` runs the unit tests and skips database integration tests. The integration command loads `backend/.env`, switches to the separate `bgroceries_test` database, applies migrations there, and runs the complete suite. This database must already exist; Windows `setup:local` creates it. Never point integration tests at business data.

## Stop and restart

Press **Ctrl+C** in each API, frontend, and worker terminal. This leaves the local PostgreSQL cluster running and preserves its data. To stop the Windows helper's database after stopping the application:

```powershell
& 'C:/Program Files/PostgreSQL/18/bin/pg_ctl.exe' -D .local/postgres -m fast -w stop
```

Use your custom `PG_BIN` path if applicable. Restart later with `npm run setup:local`. To stop the optional Redis container, use `docker stop bgroceries-dev-redis`.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Missing `DATABASE_URL` or invalid JWT configuration | Configure `backend/.env`; local commands do not load the root Docker `.env`. |
| Python package missing | Install `requirements.txt` with the interpreter that starts the API. |
| Database connection refused / health returns 503 | Start PostgreSQL, verify the URL and credentials, then run setup. |
| Missing database tables | Run `npm run setup:backend` against the intended development database. |
| `EADDRINUSE` on port 4000 | Stop the other API process, or change `PORT` and the frontend proxy together. |
| Browser says origin is not allowed | Add the exact browser scheme, hostname, and port to `CORS_ORIGINS`, then restart the API. |
| Worker reports Redis connection refused | Start Redis and check `REDIS_URL`, then restart the worker. |
| Generated administrator password fails | An existing account keeps its original password; verify which database and environment file you are using. |

For the full Docker stack and deployment options, see the [main README](../README.md).
