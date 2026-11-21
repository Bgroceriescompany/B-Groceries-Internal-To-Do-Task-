import pg from "pg";

const guidance =
  "Set DATABASE_URL in backend/.env (or NEON_DATABASE_URL in the root .env for Docker) to a direct Neon PostgreSQL URL with sslmode=verify-full and schema=bgroceries.";

let url;
try {
  url = new URL(process.env.DATABASE_URL);
} catch {
  throw new Error(guidance);
}

if (
  !["postgres:", "postgresql:"].includes(url.protocol) ||
  !/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(url.hostname) ||
  url.hostname.split(".")[0].endsWith("-pooler") ||
  (url.port && url.port !== "5432") ||
  !url.username ||
  !url.password ||
  url.pathname.length <= 1 ||
  url.searchParams.getAll("sslmode").join(",") !== "verify-full" ||
  url.searchParams.getAll("schema").join(",") !== "bgroceries"
) {
  throw new Error(guidance);
}

const client = new pg.Client({
  connectionString: url.href,
  connectionTimeoutMillis: 15_000,
});
try {
  await client.connect();
  await client.query("SELECT 1");
  console.log("Verified the Neon PostgreSQL connection.");
} catch (error) {
  console.error("Could not connect to Neon.", error.code ?? error.name);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
