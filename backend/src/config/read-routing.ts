import type { Prisma, PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { Request } from "express";
import { createDatabase } from "./database.js";
import { recordReplica } from "./performance.js";
import { HttpError } from "../utils/errors.js";

type Models = Pick<
  Prisma.TransactionClient,
  "task" | "user" | "department" | "notification" | "audit" | "approval"
>;
export type Reader = {
  [M in keyof Models]: Pick<
    Models[M],
    "findMany" | "count" | "findUniqueOrThrow" | "groupBy"
  >;
} & Pick<Prisma.TransactionClient, "$queryRaw">;
export type ReadFence = { primaryLsn: string | null; branch: string | null };
type Probe = {
  hasReplay: boolean;
  recovery: boolean;
  lag: number | null;
  branch: string | null;
};
type ReadOperation<T> = (reader: Reader) => Promise<T>;
function urlFor(value: string, name: string) {
  try {
    const url = new URL(value);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname ||
      url.pathname.length < 2
    )
      throw Error();
    return url;
  } catch {
    throw Error(name + " must be a PostgreSQL connection URL");
  }
}
export function replicaConnection(
  primary: string,
  replica: string | undefined,
  enabled: boolean,
) {
  const writer = urlFor(primary, "DATABASE_URL");
  if (!enabled) return;
  if (!replica) throw Error("READ_REPLICA_ENABLED requires DATABASE_READ_URL");
  const reader = urlFor(replica, "DATABASE_READ_URL");
  const schema = writer.searchParams.get("schema") ?? "public";
  if (
    reader.pathname !== writer.pathname ||
    (reader.searchParams.get("schema") ?? schema) !== schema
  )
    throw Error("Primary and replica database and schema must match");
  if (
    reader.hostname.replace("-pooler.", ".") ===
      writer.hostname.replace("-pooler.", ".") &&
    (reader.port || "5432") === (writer.port || "5432")
  )
    throw Error("DATABASE_READ_URL must identify a separate replica endpoint");
  reader.searchParams.set("schema", schema);
  return reader.href;
}
function transient(error: unknown) {
  const e = error as {
    code?: string;
    message?: string;
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { kind?: string; originalCode?: string } };
    };
    cause?: { code?: string; kind?: string };
  };
  const cause = e?.meta?.driverAdapterError?.cause;
  const codes = [e?.code, e?.meta?.code, cause?.originalCode, e?.cause?.code];
  return (
    codes.some(
      (c) =>
        c &&
        /^(08[A-Z0-9]{3}|57P0[123]|57014|53300|P100[128]|P1017|P2024|P2028|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|ECONNREFUSED|EAI_AGAIN)$/.test(
          c,
        ),
    ) ||
    [
      "SocketTimeout",
      "ConnectionClosed",
      "DatabaseNotReachable",
      "TlsConnectionError",
    ].includes(cause?.kind ?? e?.cause?.kind ?? "") ||
    /query read timeout|timeout exceeded when trying to connect|connection terminated unexpectedly|connection terminated due to connection timeout/i.test(
      e?.message ?? "",
    )
  );
}
export class DatabaseRouting {
  readonly primary: PrismaClient;
  private readonly replica?: PrismaClient;
  private readonly neonPrimary: boolean;
  private blockedUntil = 0;
  private fallbacks = 0;
  private windowStart = 0;
  private inFallback = 0;
  private probing = false;
  constructor(
    primary: string,
    readUrl: string | undefined,
    enabled: boolean,
    private readonly log: Logger,
  ) {
    const replica = replicaConnection(primary, readUrl, enabled);
    this.neonPrimary = urlFor(primary, "DATABASE_URL").hostname.endsWith(
      ".neon.tech",
    );
    this.primary = createDatabase(primary);
    if (replica) this.replica = createDatabase(replica, "replica");
  }
  write<T>(operation: (primary: PrismaClient) => Promise<T>) {
    return operation(this.primary);
  }
  private async probe(fence: ReadFence, reader: Reader) {
    const [state] = await reader.$queryRaw<Probe[]>`
      SELECT pg_is_in_recovery() AS recovery,
        CASE WHEN pg_last_wal_replay_lsn() IS NOT NULL THEN greatest(0,pg_wal_lsn_diff(${fence.primaryLsn}::pg_lsn,pg_last_wal_replay_lsn()))::float8 END AS lag,
        pg_last_wal_replay_lsn() IS NOT NULL AS "hasReplay",
        current_setting('neon.timeline_id',true) AS branch`;
    return state;
  }
  private matches(state: Probe, writer: ReadFence) {
    return (
      state.recovery &&
      state.hasReplay &&
      state.branch === writer.branch &&
      (!this.neonPrimary || !!writer.branch)
    );
  }
  async read<T>(req: Request, operation: ReadOperation<T>): Promise<T> {
    const fence = req.authSession;
    if (
      !this.replica ||
      req.get("X-Read-Consistency") === "primary" ||
      !fence?.primaryLsn
    )
      return operation(this.primary);
    const now = Date.now();
    const deadline = this.blockedUntil;
    if (now >= deadline && (!deadline || !this.probing)) {
      const recovering = !!this.blockedUntil;
      if (recovering) this.probing = true;
      try {
        // Pin the replay check and reads to the same backend, including with PgBouncer.
        const result = await this.replica.$transaction(
          async (tx) => {
            const state = await this.probe(fence, tx);
            if (!this.matches(state, fence))
              throw new Error("Invalid replica topology");
            recordReplica("probe", state.lag);
            if (state.lag !== 0) return { fresh: false } as const;
            return { fresh: true, data: await operation(tx) } as const;
          },
          { maxWait: 1200, timeout: 5000, isolationLevel: "ReadCommitted" },
        );
        if (this.blockedUntil === deadline) this.blockedUntil = 0;
        if (result.fresh) return result.data;
      } catch (error) {
        const topology =
          error instanceof Error &&
          error.message === "Invalid replica topology";
        if (!topology && !transient(error)) throw error;
        if (!this.blockedUntil || now >= this.blockedUntil)
          this.log.warn(
            { reason: topology ? "topology" : "unavailable" },
            "Replica circuit opened",
          );
        this.blockedUntil = Date.now() + 15000;
        recordReplica("failure");
      } finally {
        if (recovering) this.probing = false;
      }
    }
    return this.fallback(operation);
  }
  private async fallback<T>(operation: ReadOperation<T>): Promise<T> {
    const now = Date.now();
    if (now - this.windowStart >= 10000) {
      this.windowStart = now;
      this.fallbacks = 0;
    }
    if (this.inFallback >= 1 || this.fallbacks >= 20) {
      recordReplica("shed");
      throw new HttpError(503, "Read service temporarily busy");
    }
    this.inFallback++;
    this.fallbacks++;
    recordReplica("fallback");
    try {
      return await this.primary.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          // Shared across warm instances. At most two fallback operations run domain queries at once.
          const [slot] = await tx.$queryRaw<{ admitted: boolean }[]>`
          SELECT set_config('statement_timeout','2500ms',true),
            (pg_try_advisory_xact_lock(1695233701,1) OR pg_try_advisory_xact_lock(1695233701,2)) AS admitted`;
          if (!slot.admitted) {
            recordReplica("shed");
            throw new HttpError(503, "Read service temporarily busy");
          }
          return operation(tx);
        },
        { maxWait: 1000, timeout: 3500 },
      );
    } finally {
      this.inFallback--;
    }
  }
  async health() {
    const [writer] = await this.primary.$queryRaw<
      (ReadFence & { writable: boolean })[]
    >`
      SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off' AS writable,
        pg_current_wal_insert_lsn()::text AS "primaryLsn",current_setting('neon.timeline_id',true) AS branch`;
    if (!this.replica)
      return { primary: writer.writable, replica: "disabled" as const };
    try {
      const r = await this.probe(writer, this.replica);
      return {
        primary: writer.writable,
        replica: this.matches(r, writer)
          ? r.lag === 0
            ? "ready"
            : "lagging"
          : "invalid",
        lagBytes: r.lag,
      };
    } catch {
      return { primary: writer.writable, replica: "unavailable" };
    }
  }
  async disconnect() {
    await Promise.all([
      this.primary.$disconnect(),
      this.replica?.$disconnect(),
    ]);
  }
}
