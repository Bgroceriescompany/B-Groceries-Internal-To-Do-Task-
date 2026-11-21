import { spawnSync } from "node:child_process";
process.loadEnvFile("backend/.env");
const url = new URL(process.env.DATABASE_URL);
url.pathname = "/bgroceries_test";
const env = {
  ...process.env,
  DATABASE_URL: url.toString(),
  INTEGRATION_TEST: "1",
  NODE_ENV: "test",
};
for (const args of [
  ["run", "migrate", "-w", "backend"],
  ["run", "test", "-w", "backend"],
]) {
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env,
    windowsHide: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
