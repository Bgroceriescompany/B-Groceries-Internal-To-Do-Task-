import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
if (existsSync(".env"))
  throw Error(".env already exists; refusing to overwrite");
let text = readFileSync(".env.example", "utf8");
text = text
  .replace(
    "replace-with-strong-database-password",
    randomBytes(24).toString("hex"),
  )
  .replace(
    "replace-with-at-least-32-random-characters",
    randomBytes(48).toString("hex"),
  )
  .replace(
    "replace-with-strong-admin-password",
    randomBytes(18).toString("base64url"),
  );
writeFileSync(".env", text, { mode: 0o600 });
console.log(
  "Created .env. Read SEED_EMAIL and SEED_PASSWORD there to sign in.",
);
