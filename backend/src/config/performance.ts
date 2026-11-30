import { AsyncLocalStorage } from "node:async_hooks";
import {
  createHistogram,
  monitorEventLoopDelay,
  performance,
} from "node:perf_hooks";
import type { RequestHandler } from "express";
import type { Logger } from "pino";
import type pg from "pg";

type Timings = {
  primaryQueries: number;
  replicaQueries: number;
  replicaFailures: number;
  replicaFallbacks: number;
  fallbackShed: number;
  replicaLagBytes: number | null;
  slowQueries: number;
  maxSqlMs: number;
  acquireMs: number;
  sqlMs: number;
  authMs: number;
  jsonMs: number;
  sqlCalls: number;
  checkouts: number;
  maxWaiting: number;
  poolSize: number;
  poolIdle: number;
};
const requests = new AsyncLocalStorage<Timings>();

export function recordReplica(
  event: "probe" | "failure" | "fallback" | "shed",
  lag: number | null = null,
) {
  const m = requests.getStore();
  if (!m) return;
  if (event === "failure") m.replicaFailures++;
  if (event === "fallback") m.replicaFallbacks++;
  if (event === "shed") m.fallbackShed++;
  if (event === "probe") m.replicaLagBytes = lag;
}
export async function timeAuth<T>(operation: () => Promise<T>) {
  const metrics = requests.getStore();
  if (!metrics) return operation();
  const start = performance.now();
  try {
    return await operation();
  } finally {
    metrics.authMs += performance.now() - start;
  }
}

// Both pg APIs have callback and promise overloads. Keep their original return
// values and re-enter the initiating context when a queued pool checkout resolves.
function timed<T extends (...args: any[]) => any>(
  fn: T,
  field: "acquireMs" | "sqlMs",
  pool: pg.Pool,
  targetRole: "primary" | "replica",
): T {
  return new Proxy(fn, {
    apply(target, receiver, args) {
      const metrics = requests.getStore();
      if (!metrics) return Reflect.apply(target, receiver, args);
      const start = performance.now();
      if (field === "acquireMs") {
        metrics.checkouts++;
        metrics.maxWaiting = Math.max(metrics.maxWaiting, pool.waitingCount);
        metrics.poolSize = pool.totalCount;
        metrics.poolIdle = pool.idleCount;
      } else {
        metrics.sqlCalls++;
        if (targetRole === "primary") metrics.primaryQueries++;
        else metrics.replicaQueries++;
      }
      const done = () => {
        const duration = performance.now() - start;
        metrics[field] += duration;
        if (field === "sqlMs") {
          metrics.maxSqlMs = Math.max(metrics.maxSqlMs, duration);
          if (duration >= 250) metrics.slowQueries++;
        }
      };
      const callback = args.at(-1);
      if (typeof callback === "function") {
        args[args.length - 1] = function (this: unknown, ...result: unknown[]) {
          done();
          return requests.run(metrics, () => callback.apply(this, result));
        };
      }
      try {
        const result = Reflect.apply(target, receiver, args);
        return result && typeof result.finally === "function"
          ? result.finally(done)
          : result;
      } catch (error) {
        done();
        throw error;
      }
    },
  });
}
export function observePool(pool: pg.Pool, targetRole: "primary" | "replica") {
  pool.connect = timed(pool.connect, "acquireMs", pool, targetRole);
  pool.on("connect", (client) => {
    client.query = timed(client.query, "sqlMs", pool, targetRole);
  });
}
export function performanceMonitor(logger: Logger): RequestHandler {
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  const routes = new Map<
    string,
    {
      latency: ReturnType<typeof createHistogram>;
      clientErrors: number;
      serverErrors: number;
    }
  >();
  let windowStart = Date.now();
  function record(route: string, ms: number, status: number) {
    const now = Date.now();
    if (now - windowStart >= 60000) {
      for (const [route, v] of routes)
        logger.info(
          {
            route,
            windowMs: now - windowStart,
            requests: v.latency.count,
            p50Ms: v.latency.percentile(50) / 1000,
            p95Ms: v.latency.percentile(95) / 1000,
            p99Ms: v.latency.percentile(99) / 1000,
            clientErrors: v.clientErrors,
            serverErrors: v.serverErrors,
            errorRate: (v.clientErrors + v.serverErrors) / v.latency.count,
          },
          "API latency window",
        );
      routes.clear();
      windowStart = now;
    }
    let v = routes.get(route);
    if (!v) {
      v = {
        latency: createHistogram({ highest: 3600000000, figures: 2 }),
        clientErrors: 0,
        serverErrors: 0,
      };
      routes.set(route, v);
    }
    v.latency.record(Math.max(1, Math.round(ms * 1000)));
    if (status >= 500) v.serverErrors++;
    else if (status >= 400) v.clientErrors++;
  }
  setInterval(() => {
    const maxMs = lag.max / 1e6;
    if (maxMs > 100)
      logger.warn(
        { maxMs, p99Ms: lag.percentile(99) / 1e6 },
        "Event loop delay",
      );
    lag.reset();
  }, 10000).unref();
  return (req, res, next) => {
    const start = performance.now();
    const metrics: Timings = {
      primaryQueries: 0,
      replicaQueries: 0,
      replicaFailures: 0,
      replicaFallbacks: 0,
      fallbackShed: 0,
      replicaLagBytes: null,
      slowQueries: 0,
      maxSqlMs: 0,
      acquireMs: 0,
      sqlMs: 0,
      authMs: 0,
      jsonMs: 0,
      sqlCalls: 0,
      checkouts: 0,
      maxWaiting: 0,
      poolSize: 0,
      poolIdle: 0,
    };
    const json = res.json;
    const send = res.send;
    let jsonStart: number | undefined;
    res.json = function (body) {
      jsonStart = performance.now();
      try {
        return json.call(this, body);
      } finally {
        jsonStart = undefined;
      }
    };
    res.send = function (body) {
      if (jsonStart !== undefined) {
        metrics.jsonMs += performance.now() - jsonStart;
        jsonStart = undefined;
      }
      return send.call(this, body);
    };
    res.once("finish", () => {
      const totalMs = performance.now() - (req.functionEntryAt ?? start);
      record(
        req.method + " " + (req.route?.path ?? "(middleware)"),
        totalMs,
        res.statusCode,
      );
      logger.info(
        {
          route: req.route?.path ?? "(middleware)",
          method: req.method,
          status: res.statusCode,
          region: process.env.VERCEL_REGION,
          firstInvocation: req.firstInvocation,
          handlerSetupMs:
            req.functionEntryAt === undefined
              ? undefined
              : start - req.functionEntryAt,
          ...metrics,
          totalMs,
        },
        "API timing",
      );
    });
    requests.run(metrics, next);
  };
}
