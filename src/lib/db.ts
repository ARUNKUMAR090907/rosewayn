import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { env } from "./env";

// bigint → number (all counters/paise fit comfortably in 2^53); DATE stays a 'YYYY-MM-DD' string.
pg.types.setTypeParser(20, (v) => parseInt(v, 10));
pg.types.setTypeParser(1082, (v) => v);

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
}

const g = globalThis as unknown as { __pool?: pg.Pool };

function getSslConfig(url: string, isProd: boolean) {
  if (url.includes("sslmode=require") || url.includes("ssl=true") || url.includes("neon.tech") || isProd) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}
export function pool(): pg.Pool {
  if (!g.__pool) {
    const e = env();
    const ssl = getSslConfig(e.databaseUrl, e.isProd);
    g.__pool = new pg.Pool({
      connectionString: e.databaseUrl,
      max: e.pgPoolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      ssl,
    });

    g.__pool.on("error", (err) => console.error("[pg pool]", err.message));
  }

  return g.__pool;
}

export async function closePool() {
  if (g.__pool) {
    await g.__pool.end();
    g.__pool = undefined;
  }
}

/** Check database connectivity and roundtrip latency */
export async function checkDatabaseHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    const r = await pool().query("SELECT 1 AS alive");
    return { ok: r.rows[0]?.alive === 1, latencyMs: Date.now() - start };
  } catch (err: any) {
    return { ok: false, latencyMs: Date.now() - start, error: err?.message || "Database connection error" };
  }
}

/** Pool-backed executor (autocommit per statement). */
export const db: Db = {
  async query(sql, params) {
    const r = await pool().query(sql, params as any[]);
    return { rows: r.rows, rowCount: r.rowCount ?? 0 };
  },
};

const RETRYABLE = new Set(["40001", "40P01"]); // serialization failure, deadlock

/** Run fn inside a transaction; retries on deadlock/serialization failures. */
export async function withTx<T>(fn: (tx: Db) => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    const client = await pool().connect();
    // Serialize queries on the single transaction client so Promise.all(tx.query(...)) never triggers concurrent client.query() deprecation/errors.
    let chain: Promise<unknown> = Promise.resolve();
    const runSerialized = <R>(op: () => Promise<R>): Promise<R> => {
      const next = chain.then(op, op);
      chain = next.catch(() => { });
      return next;
    };
    try {
      await runSerialized(() => client.query("BEGIN"));
      const tx: Db = {
        async query(sql, params) {
          const r = await runSerialized(() => client.query(sql, params as any[]));
          return { rows: r.rows, rowCount: r.rowCount ?? 0 };
        },
      };
      const out = await fn(tx);
      await runSerialized(() => client.query("COMMIT"));
      return out;
    } catch (err: any) {
      try {
        await runSerialized(() => client.query("ROLLBACK"));
      } catch { }
      if (RETRYABLE.has(err?.code) && i < attempts) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}

export async function one<T = any>(d: Db, sql: string, params?: unknown[]): Promise<T | null> {
  const r = await d.query<T>(sql, params);
  return r.rows[0] ?? null;
}

export function isUniqueViolation(err: any, constraint?: string) {
  return err?.code === "23505" && (!constraint || err?.constraint === constraint);
}

/**
 * Apply db/migrations/*.sql in order. Safe to run repeatedly and concurrently.
 * Uses a DIRECT migration connection (MIGRATION_DATABASE_URL) rather than the pooled connection
 * so that session-level advisory locks work reliably even when PgBouncer / Neon connection pooling is enabled.
 */
export async function migrate(dir = path.resolve(/*turbopackIgnore: true*/ "db/migrations")) {
  const e = env();
  const migrationUrl = e.migrationDatabaseUrl;
  const ssl = getSslConfig(migrationUrl, e.isProd);
  const client = new pg.Client({
    connectionString: migrationUrl,
    ssl,
    statement_timeout: 60_000,
  });

  await client.connect();
  const applied: string[] = [];

  try {
    await client.query("SET client_encoding = 'UTF8'");
    await client.query("SELECT pg_advisory_lock(727274)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");

    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    const files = fs.readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => f.endsWith(".sql")).sort();

    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, f), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [f]);
        await client.query("COMMIT");
        applied.push(f);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${f} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(727274)");
    } catch { }
    await client.end();
  }
  return applied;
}
