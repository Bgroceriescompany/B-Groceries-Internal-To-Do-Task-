import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const production = process.env.VERCEL_ENV === "production";
if (production) {
  for (const [name, minLength] of [
    ["DATABASE_URL", 1],
    ["JWT_SECRET", 32],
    ["SEED_EMAIL", 1],
    ["SEED_PASSWORD", 12],
    ["CRON_SECRET", 16],
  ]) {
    if ((process.env[name]?.length ?? 0) < minLength) {
      throw new Error(`Set ${name} in Vercel's Production environment.`);
    }
  }
}

const steps = [
  ["generate", "backend"],
  ["build", "backend"],
  ["build", "frontend"],
];
if (production) steps.push(["migrate", "backend"], ["seed", "backend"]);

for (const [script, workspace] of steps) {
  const result = spawnSync("npm", ["run", script, "-w", workspace], {
    shell: process.platform === "win32",
    stdio: "inherit",
    env: { ...process.env, VITE_VERCEL_DEPLOYMENT: "1" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const font = readFileSync(
  new URL("../backend/assets/NotoSansKhmer-Regular.ttf", import.meta.url),
);
writeFileSync(
  new URL("../backend/dist/report-font.cjs", import.meta.url),
  `module.exports = Buffer.from("${font.toString("base64")}", "base64");\n`,
);
