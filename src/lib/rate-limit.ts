import { db } from "./db";
import { rateLimited } from "./errors";

/**
 * Fixed-window counter in Postgres (works across many app instances).
 * Uses the pool directly so a rejection is recorded even if the caller's transaction rolls back.
 * Fails OPEN on database errors only for non-sensitive limits; sensitive callers pass failClosed.
 */
export async function rateLimit(key: string, limit: number, windowSec: number, opts: { failClosed?: boolean } = {}): Promise<void> {
  try {
    const r = await db.query<{ count: number }>(
      `INSERT INTO rate_limits(key, window_start, count)
       VALUES ($1, to_timestamp(floor(extract(epoch FROM now()) / $2) * $2), 1)
       ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1
       RETURNING count`,
      [key, windowSec],
    );
    if (r.rows[0].count > limit) throw rateLimited();
  } catch (e: any) {
    if (e?.code === "rate_limited") throw e;
    if (opts.failClosed) throw rateLimited("Service is busy. Please try again shortly.");
  }
}

export async function purgeRateLimits() {
  await db.query("DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'");
}
