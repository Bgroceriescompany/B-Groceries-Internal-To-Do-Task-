// Reads aggregate diagnostics only. Never print connection strings, SQL text or plan literals.
import pg from "pg";
import { performance } from "node:perf_hooks";

const url = new URL(process.env.NEON_DATABASE_URL || process.env.DATABASE_URL);
const client = new pg.Client({
  connectionString: url.href,
  connectionTimeoutMillis: 10000,
  application_name: "performance-audit",
});
try {
  const start = performance.now();
  await client.connect();
  console.log("connectMs", Math.round(performance.now() - start));
  await client.query("BEGIN READ ONLY");
  await client.query(
    "SELECT set_config('search_path', quote_ident($1) || ',public', true)",
    [url.searchParams.get("schema") || "public"],
  );
  await client.query("SET LOCAL statement_timeout = '5s'");
  const capability = await client.query(
    "SELECT NOT pg_is_in_recovery() AS primary, current_setting('neon.timeline_id',true) IS NOT NULL AS branch_metadata, pg_current_wal_insert_lsn() IS NOT NULL AS write_position",
  );
  console.log("primaryCapabilities", capability.rows[0]);
  const rtt = [];
  for (let i = 0; i < 7; i++) {
    const t = performance.now();
    await client.query("SELECT 1");
    rtt.push(Math.round(performance.now() - t));
  }
  console.log("warmSelect1Ms", rtt);
  console.table(
    (
      await client.query(
        `SELECT relname, n_live_tup, seq_scan, idx_scan FROM pg_stat_user_tables WHERE schemaname=current_schema() ORDER BY n_live_tup DESC LIMIT 20`,
      )
    ).rows,
  );
  console.table(
    (
      await client.query(
        `SELECT tablename,indexname FROM pg_indexes WHERE schemaname=current_schema() AND tablename IN ('Task','Session','User','Audit','Notification') ORDER BY tablename,indexname`,
      )
    ).rows,
  );
  console.table(
    (
      await client.query(`SELECT count(*) AS connections,
    count(*) FILTER (WHERE wait_event_type = 'Lock') AS lock_waiters,
    count(*) FILTER (WHERE state = 'idle in transaction') AS idle_in_transaction
    FROM pg_stat_activity WHERE datname = current_database()`)
    ).rows,
  );
  const ext = await client.query(
    "SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_stat_statements'",
  );
  if (ext.rowCount) {
    console.table(
      (
        await client.query(`SELECT queryid, calls, round(mean_exec_time::numeric,2) AS mean_ms,
      round(total_exec_time::numeric,1) AS total_ms, rows FROM ${pg.escapeIdentifier(ext.rows[0].schema)}.pg_stat_statements
      WHERE dbid = (SELECT oid FROM pg_database WHERE datname=current_database())
      ORDER BY total_exec_time DESC LIMIT 10`)
      ).rows,
    );
  } else console.log("pg_stat_statements unavailable");
  for (const [label, sql] of Object.entries({
    boardColumn: `SELECT id FROM "Task" WHERE status='TODO' ORDER BY "dueAt",id LIMIT 10`,
    audit: `SELECT id FROM "Audit" ORDER BY "createdAt" DESC,id DESC LIMIT 20`,
    taskCount: `SELECT status,count(*) FROM "Task" GROUP BY status`,
  })) {
    const plan = (
      await client.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql)
    ).rows[0]["QUERY PLAN"][0];
    function nodes(n) {
      return [
        n["Index Name"] || n["Node Type"],
        ...(n.Plans || []).flatMap(nodes),
      ];
    }
    console.log(label, {
      executionMs: plan["Execution Time"],
      sharedHits: plan.Plan["Shared Hit Blocks"],
      nodes: nodes(plan.Plan),
    });
  }
} catch (err) {
  console.error("Database diagnostic failed", err.code || err.name);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
