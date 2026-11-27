import { db, type Db } from "./db";
import { env } from "./env";
import { randomToken, sha256Hex } from "./crypto";

export const COOKIE_CUSTOMER = "mb_sess";
export const COOKIE_ADMIN = "mb_admin";
export const COOKIE_CART = "mb_cart";

const LIMITS = {
  customer: { absoluteSec: 30 * 86400, idleSec: 14 * 86400 },
  admin: { absoluteSec: 8 * 3600, idleSec: 30 * 60 },
} as const;

export type SessionKind = "customer" | "admin";
export type SessionUser = {
  id: string; email: string; name: string | null; phone: string | null; role: string; status: string;
  mfa_enabled: boolean; birth_month: number | null; referral_code: string | null;
};
export type ResolvedSession = {
  id: string; kind: SessionKind; mfa_verified: boolean; reauth_at: string | null; user: SessionUser;
};

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookieHeader(name: string, value: string, maxAgeSec: number): string {
  const secure = env().isProd ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}
export const clearCookieHeader = (name: string) => cookieHeader(name, "", 0);

export async function createSession(
  d: Db, userId: string, kind: SessionKind, meta: { ip?: string | null; ua?: string | null; mfaVerified?: boolean } = {},
): Promise<{ token: string; maxAgeSec: number }> {
  const token = randomToken(32);
  const { absoluteSec } = LIMITS[kind];
  await d.query(
    `INSERT INTO sessions(user_id, token_hash, kind, mfa_verified, expires_at, ip, user_agent)
     VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5), $6, $7)`,
    [userId, sha256Hex(token), kind, !!meta.mfaVerified, absoluteSec, meta.ip ?? null, (meta.ua ?? "").slice(0, 300)],
  );
  return { token, maxAgeSec: absoluteSec };
}

export async function resolveSession(token: string | undefined, kind: SessionKind, d: Db = db): Promise<ResolvedSession | null> {
  if (!token) return null;
  const { idleSec } = LIMITS[kind];
  const r = await d.query(
    `SELECT s.id, s.kind, s.mfa_verified, s.reauth_at, s.last_seen_at,
            u.id AS uid, u.email, u.name, u.phone, u.role, u.status, u.mfa_enabled, u.birth_month, u.referral_code
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.kind = $2 AND s.expires_at > now()
        AND s.last_seen_at > now() - make_interval(secs => $3)`,
    [sha256Hex(token), kind, idleSec],
  );
  const row = r.rows[0];
  if (!row || row.status !== "active") return null;
  // Touch at most once a minute.
  await d.query("UPDATE sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '1 minute'", [row.id]);
  return {
    id: row.id, kind: row.kind, mfa_verified: row.mfa_verified, reauth_at: row.reauth_at,
    user: {
      id: row.uid, email: row.email, name: row.name, phone: row.phone, role: row.role, status: row.status,
      mfa_enabled: row.mfa_enabled, birth_month: row.birth_month, referral_code: row.referral_code,
    },
  };
}

export async function destroySessionByToken(token: string | undefined, d: Db = db) {
  if (token) await d.query("DELETE FROM sessions WHERE token_hash = $1", [sha256Hex(token)]);
}
export async function destroyAllSessions(userId: string, d: Db = db) {
  await d.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}
