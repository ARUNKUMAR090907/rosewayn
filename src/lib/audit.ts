import type { Db } from "./db";

export type Actor = { id: string | null; email?: string | null; role?: string | null; ip?: string | null };

const SECRET_KEY = /pass(word)?|secret|token|otp|pin|hash|authorization|cookie/i;
function redact(v: any, depth = 0): any {
  if (depth > 4 || v == null) return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, any> = {};
    for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(val, depth + 1);
    return out;
  }
  if (typeof v === "string" && v.length > 500) return v.slice(0, 500) + "…";
  return v;
}

/** Append an audit record. Pass the transaction `Db` so the audit row commits/rolls back with the action itself. */
export async function audit(d: Db, actor: Actor, action: string, target?: { type: string; id?: string | null }, detail: Record<string, unknown> = {}) {
  await d.query(
    `INSERT INTO audit_logs(actor_id, actor_email, actor_role, action, target_type, target_id, detail, ip)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [actor.id, actor.email ?? null, actor.role ?? null, action, target?.type ?? null, target?.id ?? null, JSON.stringify(redact(detail)), actor.ip ?? null],
  );
}
