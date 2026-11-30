import type { Request } from "express";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DatabaseRouting,
  replicaConnection,
  type Reader,
  type ReadFence,
} from "../src/config/read-routing.js";

describe("replica configuration", () => {
  const primary = "postgres://localhost:55441/fixture_test?schema=app";
  it("keeps routing off without replica credentials", () =>
    expect(replicaConnection(primary, undefined, false)).toBeUndefined());
  it("inherits the application schema", () =>
    expect(
      new URL(
        replicaConnection(
          primary,
          "postgres://localhost:55442/fixture_test",
          true,
        )!,
      ).searchParams.get("schema"),
    ).toBe("app"));
  it("rejects missing, identical or mismatched targets", () => {
    for (const reader of [
      undefined,
      primary,
      "postgres://localhost:55442/other",
      "postgres://localhost:55442/fixture_test?schema=other",
    ])
      expect(() => replicaConnection(primary, reader, true)).toThrow();
  });
});

// This suite intentionally pauses replay. Run only against two disposable local clusters.
describe.skipIf(process.env.REPLICA_ROUTING_TEST !== "1")(
  "physical PostgreSQL routing",
  () => {
    const log = pino({ level: "silent" });
    let routing: DatabaseRouting,
      standby: pg.Client,
      writer: string,
      reader: string;
    const target = (db: Reader) =>
      db.$queryRaw<
        { standby: boolean; readonly: boolean }[]
      >`SELECT pg_is_in_recovery() AS standby,current_setting('transaction_read_only')='on' AS readonly`;
    const req = (fence: ReadFence, strong = false) =>
      ({
        authSession: fence,
        get: () => (strong ? "primary" : undefined),
      }) as unknown as Request;
    async function fence() {
      const [row] = await routing.primary.$queryRaw<
        ReadFence[]
      >`SELECT pg_current_wal_insert_lsn()::text AS "primaryLsn",current_setting('neon.timeline_id',true) AS branch`;
      return row;
    }
    async function catchUp(f: ReadFence) {
      for (let n = 0; n < 150; n++) {
        if (
          (
            await standby.query(
              "SELECT pg_last_wal_replay_lsn()>=$1::pg_lsn AS ready",
              [f.primaryLsn],
            )
          ).rows[0].ready
        )
          return;
        await sleep(20);
      }
      throw Error("Test standby did not catch up");
    }
    beforeAll(async () => {
      writer = process.env.DATABASE_URL!;
      reader = process.env.DATABASE_READ_URL!;
      for (const url of [new URL(writer), new URL(reader)])
        if (url.hostname !== "127.0.0.1" || !url.pathname.endsWith("_test"))
          throw Error("Disposable loopback test clusters required");
      routing = new DatabaseRouting(writer, reader, true, log);
      standby = new pg.Client({ connectionString: reader });
      await standby.connect();
      expect(
        (await standby.query("SELECT pg_is_in_recovery() AS standby")).rows[0]
          .standby,
      ).toBe(true);
    });
    afterAll(async () => {
      await standby?.end();
      await routing?.disconnect();
    });
    it("routes eligible reads to recovery and explicit strong reads to the writer", async () => {
      const f = await fence();
      await catchUp(f);
      expect(await routing.read(req(f), target)).toEqual([
        { standby: true, readonly: true },
      ]);
      expect(await routing.read(req(f, true), target)).toEqual([
        { standby: false, readonly: false },
      ]);
      expect((await routing.health()).replica).toBe("ready");
    });
    it("reads a committed write during paused replay and resumes serving it from the standby", async () => {
      const name = "Routing-" + randomUUID();
      await standby.query("SELECT pg_wal_replay_pause()");
      try {
        for (
          let i = 0;
          i < 100 &&
          (
            await standby.query(
              "SELECT pg_get_wal_replay_pause_state() AS state",
            )
          ).rows[0].state !== "paused";
          i++
        )
          await sleep(10);
        expect(
          (
            await standby.query(
              "SELECT pg_get_wal_replay_pause_state() AS state",
            )
          ).rows[0].state,
        ).toBe("paused");
        await routing.write((db) =>
          db.$transaction(async (tx) => {
            const [first] = await tx.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            await tx.department.create({ data: { name } });
            const [last] = await tx.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            expect(first.pid).toBe(last.pid);
          }),
        );
        const f = await fence();
        const lookup = async (db: Reader) => ({
          location: (await target(db))[0],
          count: await db.department.count({ where: { name } }),
        });
        expect(
          (
            await standby.query(
              'SELECT count(*)::int AS n FROM "Department" WHERE name=$1',
              [name],
            )
          ).rows[0].n,
        ).toBe(0);
        expect(await routing.read(req(f), lookup)).toEqual({
          location: { standby: false, readonly: true },
          count: 1,
        });
        await standby.query("SELECT pg_wal_replay_resume()");
        await catchUp(f);
        expect(await routing.read(req(f), lookup)).toEqual({
          location: { standby: true, readonly: true },
          count: 1,
        });
      } finally {
        await standby.query("SELECT pg_wal_replay_resume()");
        await routing.primary.department.deleteMany({ where: { name } });
      }
    });
    it("respects the shared fallback capacity across instances", async () => {
      const dead = new URL(reader);
      dead.port = "1";
      const outage = new DatabaseRouting(writer, dead.href, true, log);
      try {
        const r = req(await fence());
        await routing.primary.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(1695233701,1),pg_try_advisory_xact_lock(1695233701,2)`;
          await expect(outage.read(r, target)).rejects.toMatchObject({
            status: 503,
          });
        });
        expect(await outage.read(r, target)).toEqual([
          { standby: false, readonly: true },
        ]);
      } finally {
        await outage.disconnect();
      }
    });
    it("propagates a SQL error once and never replays a write", async () => {
      const f = await fence();
      await catchUp(f);
      const invalid = vi.fn((db: Reader) => db.$queryRaw`SELECT 1/0`);
      await expect(routing.read(req(f), invalid)).rejects.toThrow();
      expect(invalid).toHaveBeenCalledTimes(1);
      const write = vi.fn(async () => {
        throw Error("fixture");
      });
      await expect(routing.write(write)).rejects.toThrow("fixture");
      expect(write).toHaveBeenCalledTimes(1);
    });
    it("bounds primary fallback and opens the circuit on a refused connection", async () => {
      const dead = new URL(reader);
      dead.port = "1";
      const unavailable = new DatabaseRouting(writer, dead.href, true, log);
      const warning = vi.spyOn(log, "warn");
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let entered!: () => void;
      const started = new Promise<void>((r) => (entered = r));
      try {
        const r = req(await fence());
        expect(await unavailable.read(r, target)).toEqual([
          { standby: false, readonly: true },
        ]);
        const pending = unavailable.read(r, async (db) => {
          entered();
          await held;
          return target(db);
        });
        await started;
        await expect(unavailable.read(r, target)).rejects.toMatchObject({
          status: 503,
        });
        release();
        await pending;
        expect(warning).toHaveBeenCalledTimes(1);
        for (let i = 2; i < 20; i++) await unavailable.read(r, target);
        await expect(unavailable.read(r, target)).rejects.toMatchObject({
          status: 503,
        });
      } finally {
        release();
        warning.mockRestore();
        await unavailable.disconnect();
      }
    });
  },
);
