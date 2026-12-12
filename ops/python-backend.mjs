import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Preserve npm shortcuts for frontend developers. Python can also be invoked directly.
const backend = fileURLToPath(new URL("../backend/", import.meta.url));
const local = path.join(
  backend,
  ".venv",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
);
const child = spawn(
  existsSync(local)
    ? local
    : process.env.PYTHON ||
        (process.platform === "win32" ? "python" : "python3"),
  process.argv.slice(2),
  { cwd: backend, stdio: "inherit", windowsHide: true },
);
child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
