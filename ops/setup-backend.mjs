import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parse } from "dotenv";

const root = fileURLToPath(new URL("../", import.meta.url));
const backend = path.join(root, "backend");
const envPath = path.join(backend, ".env");

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32" && command === "npm.cmd",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (process.argv.includes("--local")) {
  if (process.platform !== "win32") {
    console.error(
      "setup:local requires Windows and PostgreSQL 18. Otherwise configure backend/.env and run npm run setup:backend.",
    );
    process.exit(1);
  }
  run(process.execPath, ["ops/local-db.mjs"]);
}

if (!existsSync(envPath)) {
  const template = readFileSync(path.join(backend, ".env.example"), "utf8")
    .replace(
      "replace-with-at-least-32-random-characters",
      randomBytes(48).toString("hex"),
    )
    .replace(
      "replace-with-a-strong-password",
      randomBytes(18).toString("base64url"),
    );
  writeFileSync(envPath, template, { mode: 0o600, flag: "wx" });
  console.log(
    "Created backend/.env with generated secrets. Set DATABASE_URL to your development database, then rerun npm run setup:backend.",
  );
  process.exit(1);
}

// Inspect configuration without printing database URLs or administrator secrets.
const config = { ...parse(readFileSync(envPath)), ...process.env };
if (!config.DATABASE_URL || config.DATABASE_URL.includes(":change-me@")) {
  console.error(
    "Set DATABASE_URL in backend/.env to your development PostgreSQL database before running setup.",
  );
  process.exit(1);
}
if (
  (config.JWT_SECRET?.length ?? 0) < 32 ||
  config.JWT_SECRET?.startsWith("replace-with-") ||
  (config.SEED_PASSWORD?.length ?? 0) < 12 ||
  config.SEED_PASSWORD?.startsWith("replace-with-")
) {
  console.error(
    "Set a random JWT_SECRET (32+ characters) and SEED_PASSWORD (12+ characters) in backend/.env.",
  );
  process.exit(1);
}

const windows = process.platform === "win32";
const python = path.join(
  backend,
  ".venv",
  windows ? "Scripts/python.exe" : "bin/python",
);
if (!existsSync(python)) {
  const interpreter = process.env.PYTHON || (windows ? "py" : "python3");
  const args = windows && interpreter === "py" ? ["-3"] : [];
  run(interpreter, [...args, "-m", "venv", ".venv"], backend);
}
run(python, [
  "-m",
  "pip",
  "install",
  "-r",
  path.join(root, "requirements.txt"),
]);

run(python, ["manage.py", "setup"], backend);
console.log(
  "Backend database ready. Run npm run dev:backend, then npm run dev:frontend in another terminal. Sign in using SEED_EMAIL and SEED_PASSWORD from backend/.env (or your existing account).",
);
