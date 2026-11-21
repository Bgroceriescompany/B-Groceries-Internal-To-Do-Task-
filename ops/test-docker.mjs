import { spawnSync } from "node:child_process";
const run = (args) => {
  const r = spawnSync("docker", args, { stdio: "inherit", windowsHide: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const code =
  "import pg from 'pg'; const url=new URL(process.env.DATABASE_URL); if(url.hostname!=='postgres') throw new Error('Use the local Docker PostgreSQL stack for integration tests'); const pool=new pg.Pool({connectionString:url.toString()}); try {const r=await pool.query(\"SELECT 1 FROM pg_database WHERE datname='bgroceries_test'\");if(!r.rowCount)await pool.query('CREATE DATABASE bgroceries_test');}finally{await pool.end();}";
run([
  "compose",
  "exec",
  "-T",
  "api",
  "node",
  "--input-type=module",
  "-e",
  code,
]);
const runner =
  "import {spawnSync} from 'node:child_process';const u=new URL(process.env.DATABASE_URL);if(u.hostname!=='postgres') throw new Error('Use the local Docker PostgreSQL stack for integration tests');u.pathname='/bgroceries_test';u.searchParams.set('schema','bgroceries');const env={...process.env,DATABASE_URL:u.toString(),INTEGRATION_TEST:'1',NODE_ENV:'test'};for(const args of [['run','migrate'],['test']]){const r=spawnSync('npm',args,{stdio:'inherit',env});if(r.status!==0)process.exit(r.status??1);}";
run([
  "compose",
  "exec",
  "-T",
  "api",
  "node",
  "--input-type=module",
  "-e",
  runner,
]);
