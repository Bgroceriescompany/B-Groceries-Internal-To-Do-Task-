import { spawnSync } from "node:child_process";

function run(command, args) {
  const r = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32" && command === "npm",
    env: { ...process.env, VITE_VERCEL_DEPLOYMENT: "1" },
  });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}
run("npm", ["run", "build", "-w", "frontend"]);
if (process.env.VERCEL_ENV === "production") {
  for (const [key, min] of Object.entries({
    DATABASE_URL: 1,
    JWT_SECRET: 32,
    SEED_EMAIL: 1,
    SEED_PASSWORD: 12,
    CRON_SECRET: 16,
  })) {
    if ((process.env[key]?.length ?? 0) < min)
      throw new Error("Configure " + key + " for production");
  }
  run("uv", [
    "run",
    "--no-project",
    "--with-requirements",
    "requirements.txt",
    "python",
    "backend/manage.py",
    "setup",
  ]);
}
