import { spawnSync } from "node:child_process";
process.loadEnvFile("backend/.env");
const url = new URL(process.env.DATABASE_URL);
url.pathname = "/bgroceries_test";
if (
  ["true", "1"].includes(
    process.env.READ_REPLICA_ENABLED ??
      (process.env.DATABASE_READ_URL ? "true" : "false"),
  )
) {
  const replica = new URL(process.env.DATABASE_READ_URL);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(replica.hostname) &&
    replica.pathname !== url.pathname
  )
    throw Error("Configure a replica of the integration test database");
  replica.pathname = url.pathname;
  process.env.DATABASE_READ_URL = replica.href;
}
const env = {
  ...process.env,
  DATABASE_URL: url.toString(),
  INTEGRATION_TEST: "1",
  NODE_ENV: "test",
};
for (const args of [
  ["run", "migrate", "-w", "backend"],
  [
    "run", "test", "-w", "backend",
    ...(env.REPLICA_ROUTING_TEST === "1" ? ["--", "--no-file-parallelism"] : []),
  ],
]) {
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env,
    windowsHide: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
