// Run with node --env-file=backend/.env ops/benchmark-api.mjs [--board].
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const url = new URL(process.env.DATABASE_URL);
if (!["127.0.0.1", "localhost"].includes(url.hostname))
  throw Error("Requires a loopback test database");
url.pathname = "/bgroceries_test";
const schema = "perf_" + randomUUID().replaceAll("-", "");
url.searchParams.set("schema", schema);
process.env.DATABASE_URL = url.href;
if (
  (!process.env.READ_REPLICA_ENABLED && !!process.env.DATABASE_READ_URL) ||
  process.env.READ_REPLICA_ENABLED === "true" ||
  process.env.READ_REPLICA_ENABLED === "1"
) {
  const reader = new URL(process.env.DATABASE_READ_URL);
  if (
    !["127.0.0.1", "localhost"].includes(reader.hostname) ||
    reader.pathname !== url.pathname
  )
    throw Error("Benchmark replica must be a loopback test database");
  reader.searchParams.set("schema", schema);
  process.env.DATABASE_READ_URL = reader.href;
}
process.env.NODE_ENV = "test";
process.env.TELEGRAM_BOT_TOKEN = "";
const control = new pg.Client({ connectionString: url.href });
await control.connect();

try {
  await control.query(`CREATE SCHEMA "${schema}"`);
  await control.query(`SET search_path TO "${schema}",public`);
  const dir = new URL("../backend/prisma/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).sort().filter((n) => /^\d/.test(n)))
    await control.query(
      await readFile(new URL(name + "/migration.sql", dir), "utf8"),
    );
  const dep = randomUUID(),
    manager = randomUUID(),
    family = randomUUID();
  await control.query("INSERT INTO \"Department\"(id,name) VALUES($1,'Team')", [
    dep,
  ]);
  await control.query(
    `INSERT INTO "User"(id,email,name,"passwordHash",role,"departmentId","idleTimeoutMinutes")
    VALUES($1,'synthetic@test.local','Fixture','unused','MANAGER',$2,5)`,
    [manager, dep],
  );
  await control.query(
    `INSERT INTO "SessionFamily"(id,"userId") VALUES($1,$2)`,
    [family, manager],
  );
  await control.query(
    `INSERT INTO "Session"(id,"familyId","userId","tokenHash","expiresAt")
    VALUES(gen_random_uuid(),$1,$2,'unused',CURRENT_TIMESTAMP + interval '1 hour')`,
    [family, manager],
  );
  const director = randomUUID(),
    directorFamily = randomUUID();
  await control.query(
    `INSERT INTO "User"(id,email,name,"passwordHash",role,"departmentId") VALUES($1,'audit@test.local','Audit','unused','DIRECTOR',$2)`,
    [director, dep],
  );
  await control.query(
    `INSERT INTO "SessionFamily"(id,"userId") VALUES($1,$2)`,
    [directorFamily, director],
  );
  await control.query(
    `INSERT INTO "Session"(id,"familyId","userId","tokenHash","expiresAt") VALUES(gen_random_uuid(),$1,$2,'auditfixture',CURRENT_TIMESTAMP+interval '1 hour')`,
    [directorFamily, director],
  );
  await control.query(
    `INSERT INTO "Audit"(id,"actorId",action,"entityId") SELECT gen_random_uuid(),$1,'Fixture','fixture' FROM generate_series(1,100)`,
    [director],
  );
  await control.query(
    `INSERT INTO "Task"(id,title,status,"dueAt","updatedAt","assigneeId","creatorId","departmentId")
    SELECT gen_random_uuid(), 'Task ' || n, (enum_range(NULL::"Status"))[1+(n%5)],CURRENT_TIMESTAMP+n*interval '1 minute',CURRENT_TIMESTAMP,$1,$1,$2
    FROM generate_series(1,1000) n`,
    [manager, dep],
  );
  await control.query(
    `INSERT INTO "Notification"(id,"userId",message,"taskId")
    SELECT gen_random_uuid(),$1,'Fixture',id FROM "Task" LIMIT 100`,
    [manager],
  );
  for (const t of [
    "Department",
    "Task",
    "User",
    "Notification",
    "Session",
    "SessionFamily",
  ])
    await control.query(`ANALYZE "${t}"`);
  const result = spawnSync(
    process.execPath,
    [
      "ops/python-backend.mjs",
      "../ops/benchmark_api.py",
      ...process.argv.slice(2),
    ],
    { stdio: "inherit", env: process.env },
  );
  if (result.status !== 0) throw Error("Python benchmark failed");
  if (process.argv.includes("--stats")) {
    // Register the extension in this disposable schema for inspection, then roll back.
    await control.query("BEGIN");
    try {
      await control.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
      const stats = await control.query(
        `SELECT calls, round(mean_exec_time::numeric,3) AS mean_ms,
          round(total_exec_time::numeric,2) AS total_ms, rows,
          CASE WHEN query LIKE '%WITH requested%' THEN 'board'
               WHEN query LIKE '%WITH filtered%' THEN 'task-list'
               WHEN query LIKE '%json_build_object%SessionFamily%' THEN 'auth'
               WHEN query LIKE '%GROUP BY d.id%' THEN 'dashboard' ELSE 'other' END AS kind
          FROM pg_stat_statements WHERE query LIKE $1 AND calls >= 10 ORDER BY total_exec_time DESC LIMIT 10`,
        ["%" + schema + "%"],
      );
      console.table(stats.rows);
    } finally {
      await control.query("ROLLBACK");
    }
  }
} finally {
  await control.query(`DROP SCHEMA "${schema}" CASCADE`);
  await control.end();
}
