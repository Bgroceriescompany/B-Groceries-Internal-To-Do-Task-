const guidance =
  "Use a Supabase direct or Session pooler PostgreSQL URL on port 5432 with ?sslmode=verify-full&schema=bgroceries.";

let url;
try {
  url = new URL(process.env.DATABASE_URL);
} catch {
  throw new Error(guidance);
}

const isSupabase =
  /^db\.[a-z0-9]+\.supabase\.co$/.test(url.hostname) ||
  /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname);

if (
  !["postgres:", "postgresql:"].includes(url.protocol) ||
  !isSupabase ||
  (url.port && url.port !== "5432") ||
  !url.username ||
  !url.password ||
  url.pathname !== "/postgres" ||
  url.searchParams.getAll("schema").join(",") !== "bgroceries" ||
  url.searchParams.getAll("sslmode").join(",") !== "verify-full"
) {
  throw new Error(guidance);
}
