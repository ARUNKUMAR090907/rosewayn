import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError, forbidden, unauthorized } from "@/lib/errors";
import { can, isStaffRole, type Permission } from "@/lib/rbac";
import { COOKIE_ADMIN, COOKIE_CUSTOMER, parseCookies, resolveSession, type ResolvedSession } from "@/lib/session";
import type { Actor } from "@/lib/audit";

export type StaffCtx = { session: ResolvedSession; actor: Actor };

export function clientIp(req: Request): string {
  if (env().trustProxy) {
    const xf = req.headers.get("x-forwarded-for");
    if (xf) return xf.split(",")[0].trim().slice(0, 64);
    const real = req.headers.get("x-real-ip");
    if (real) return real.trim().slice(0, 64);
  }
  return "unknown";
}

export const cookiesOf = (req: Request) => parseCookies(req.headers.get("cookie"));

/**
 * Server-side authorization for staff actions. Every admin API route calls this; hiding buttons is never relied upon.
 * `allowPendingMfa` is only for the MFA / enrolment endpoints themselves.
 */
export async function requireStaff(req: Request, perm?: Permission, opts: { allowPendingMfa?: boolean } = {}): Promise<StaffCtx> {
  const session = await resolveSession(cookiesOf(req)[COOKIE_ADMIN], "admin");
  if (!session) throw unauthorized("Sign in to the admin area.");
  if (!isStaffRole(session.user.role)) throw forbidden();
  if (!session.mfa_verified && !opts.allowPendingMfa) throw new AppError("mfa_required", "Two-factor authentication is required.", 401);
  if (perm && !can(session.user.role, perm)) throw forbidden();
  return { session, actor: { id: session.user.id, email: session.user.email, role: session.user.role, ip: clientIp(req) } };
}

export async function optionalCustomer(req: Request): Promise<ResolvedSession | null> {
  const s = await resolveSession(cookiesOf(req)[COOKIE_CUSTOMER], "customer");
  return s && s.user.role === "customer" ? s : null;
}
export async function requireCustomer(req: Request): Promise<ResolvedSession> {
  const s = await optionalCustomer(req);
  if (!s) throw unauthorized();
  return s;
}

/** CSRF defence in depth (cookies are also SameSite=Lax): reject cross-site browser requests. */
export function assertSameOrigin(req: Request) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const origin = req.headers.get("origin");
  if (origin) {
    let host = "";
    try { host = new URL(origin).host; } catch { throw forbidden("Bad origin."); }
    const allowed = new Set<string>([new URL(env().origin).host]);
    const h = req.headers.get("host");
    if (h) allowed.add(h);
    const fwd = req.headers.get("x-forwarded-host");
    if (fwd && env().trustProxy) allowed.add(fwd);
    if (!allowed.has(host)) throw forbidden("Cross-site request blocked.");
    return;
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw forbidden("Cross-site request blocked.");
}
