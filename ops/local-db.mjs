import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
const bin = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
const root = path.resolve(".local");
mkdirSync(root, { recursive: true });
const credentials = path.join(root, "database.json");
const config = existsSync(credentials)
  ? JSON.parse(readFileSync(credentials, "utf8"))
  : { password: randomBytes(24).toString("hex") };
if (!existsSync(credentials))
  writeFileSync(credentials, JSON.stringify(config), { mode: 0o600 });
const run = (name, args) => {
  const r = spawnSync(path.join(bin, name + ".exe"), args, {
    env: { ...process.env, PGPASSWORD: config.password },
    encoding: "utf8",
    windowsHide: true,
    ...(name === "pg_ctl" ? { stdio: "ignore" } : {}),
  });
  if (r.status !== 0) throw Error(name + " failed: " + r.stderr + r.stdout);
  return r.stdout;
};
const data = path.join(root, "postgres");
if (!existsSync(path.join(data, "PG_VERSION"))) {
  const pw = path.join(root, "pg-password");
  writeFileSync(pw, config.password, { mode: 0o600 });
  run("initdb", [
    "-D",
    data,
    "-U",
    "bgroceries",
    "--auth=scram-sha-256",
    "--encoding=UTF8",
    "--locale=C",
    "--pwfile=" + pw,
  ]);
}
const running = spawnSync(
  path.join(bin, "pg_ctl.exe"),
  ["-D", data, "status"],
  { encoding: "utf8", windowsHide: true },
);
if (running.status !== 0)
  run("pg_ctl", [
    "-D",
    data,
    "-l",
    path.join(root, "postgres.log"),
    "-o",
    "-h 127.0.0.1 -p 55432",
    "-w",
    "start",
  ]);
for (const name of ["bgroceries", "bgroceries_test"]) {
  const found = run("psql", [
    "-h",
    "127.0.0.1",
    "-p",
    "55432",
    "-U",
    "bgroceries",
    "-d",
    "postgres",
    "-tAc",
    "SELECT 1 FROM pg_database WHERE datname='" + name + "'",
  ]);
  if (!found.trim())
    run("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      "55432",
      "-U",
      "bgroceries",
      name,
    ]);
}
if (!existsSync("backend/.env"))
  writeFileSync(
    "backend/.env",
    "DATABASE_URL=postgresql://bgroceries:" +
      config.password +
      "@127.0.0.1:55432/bgroceries\nJWT_SECRET=" +
      randomBytes(48).toString("hex") +
      "\nCORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173\nREDIS_URL=redis://127.0.0.1:6379\nPORT=4000\nNODE_ENV=development\nSEED_EMAIL=admin@bgroceries.local\nSEED_PASSWORD=" +
      randomBytes(18).toString("base64url") +
      "\n",
    { mode: 0o600 },
  );
console.log(
  "Isolated local PostgreSQL ready on 127.0.0.1:55432. Credentials are in backend/.env.",
);
