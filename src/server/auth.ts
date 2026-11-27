import { db, withTx, isUniqueViolation, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import {
  hashPassword, verifyPassword, passwordProblem, encryptSecret, decryptSecret, newTotpSecret, verifyTotp,
  newRecoveryCodes, sha256Hex, randomToken,
} from "@/lib/crypto";
import { AppError, badRequest, conflict, forbidden, unauthorized, rateLimited } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { audit, type Actor } from "@/lib/audit";
import { createSession, destroyAllSessions, type ResolvedSession } from "@/lib/session";
import { isStaffRole } from "@/lib/rbac";

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const normEmail = (e: string) => e.trim().toLowerCase();
export function assertEmail(e: string) {
  if (!EMAIL_RE.test(e.trim()) || e.length > 254) throw badRequest("Enter a valid email address.");
}
const MAX_FAILS = 8;
const LOCK_MINUTES = 15;

export async function registerCustomer(input: { email: string; password: string; name?: string; phone?: string }, ctx: { ip?: string | null } = {}) {
  assertEmail(input.email);
  const problem = passwordProblem(input.password, input.email);
  if (problem) throw badRequest(problem, undefined, "weak_password");
  await rateLimit(`register:ip:${ctx.ip ?? "anon"}`, 10, 3600);
  const hash = await hashPassword(input.password);
  try {
    const r = await db.query(
      `INSERT INTO users(email, password_hash, name, phone, role, referral_code) VALUES ($1,$2,$3,$4,'customer',$5) RETURNING id`,
      [normEmail(input.email), hash, input.name?.trim() || null, input.phone?.trim() || null, randomToken(6).toUpperCase().replace(/[-_]/g, "X")],
    );
    return { id: r.rows[0].id as string };
  } catch (e) {
    // Do not reveal whether an email exists beyond what registration inherently must.
    if (isUniqueViolation(e)) throw conflict("An account with this email already exists. Try signing in.", "email_taken");
    throw e;
  }
}

type LoginResult =
  | { ok: true; token: string; maxAgeSec: number; user: { id: string; role: string }; next: "done" | "mfa" | "enroll_mfa" };

async function checkCredentials(email: string, password: string, ip?: string | null) {
  await rateLimit(`login:ip:${ip ?? "anon"}`, 30, 600, { failClosed: true });
  await rateLimit(`login:email:${normEmail(email)}`, 12, 600, { failClosed: true });
  const r = await db.query(`SELECT * FROM users WHERE lower(email) = $1 AND status = 'active'`, [normEmail(email)]);
  const u = r.rows[0];
  if (u?.locked_until && new Date(u.locked_until) > new Date()) throw rateLimited("This account is temporarily locked. Try again later.");
  const ok = await verifyPassword(password, u?.password_hash);
  if (!u || !ok) {
    if (u) {
      await db.query(
        `UPDATE users SET failed_logins = failed_logins + 1,
           locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id = $1`,
        [u.id, MAX_FAILS, LOCK_MINUTES],
      );
    }
    throw unauthorized("Incorrect email or password.");
  }
  if (u.failed_logins) await db.query("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1", [u.id]);
  return u;
}

export async function loginCustomer(email: string, password: string, ctx: { ip?: string | null; ua?: string | null } = {}): Promise<LoginResult> {
  const u = await checkCredentials(email, password, ctx.ip);
  if (u.role !== "customer") throw unauthorized("Incorrect email or password."); // staff sign in at /admin/login
  const s = await createSession(db, u.id, "customer", { ...ctx, mfaVerified: true });
  return { ok: true, ...s, user: { id: u.id, role: u.role }, next: "done" };
}

export async function loginStaff(email: string, password: string, ctx: { ip?: string | null; ua?: string | null } = {}): Promise<LoginResult> {
  const u = await checkCredentials(email, password, ctx.ip);
  if (!isStaffRole(u.role)) throw unauthorized("Incorrect email or password.");
  const s = await createSession(db, u.id, "admin", { ...ctx, mfaVerified: false });
  await audit(db, { id: u.id, email: u.email, role: u.role, ip: ctx.ip }, "auth.staff.password_ok", { type: "user", id: u.id });
  const next = u.mfa_enabled ? "mfa" : env().requireMfa ? "enroll_mfa" : "done";
  if (next === "done") await db.query("UPDATE sessions SET mfa_verified = true WHERE token_hash = $1", [sha256Hex(s.token)]);
  return { ok: true, ...s, user: { id: u.id, role: u.role }, next };
}

/** Verify a TOTP (or recovery) code against the user's seed. Returns true and updates replay state on success. */
async function checkSecondFactor(d: Db, userId: string, code: string): Promise<boolean> {
  const r = await d.query(`SELECT mfa_secret_enc, mfa_last_step, mfa_recovery_hashes FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  const u = r.rows[0];
  if (!u?.mfa_secret_enc) return false;
  const clean = code.trim();
  if (/^\d{6}$/.test(clean)) {
    const step = verifyTotp(decryptSecret(u.mfa_secret_enc), clean, Date.now(), u.mfa_last_step);
    if (step == null) return false;
    await d.query("UPDATE users SET mfa_last_step = $2 WHERE id = $1", [userId, step]);
    return true;
  }
  const h = sha256Hex(clean.toLowerCase());
  if ((u.mfa_recovery_hashes as string[]).includes(h)) {
    await d.query("UPDATE users SET mfa_recovery_hashes = array_remove(mfa_recovery_hashes, $2) WHERE id = $1", [userId, h]);
    return true;
  }
  return false;
}

export async function completeMfaLogin(session: ResolvedSession, code: string, ip?: string | null) {
  await rateLimit(`mfa:${session.user.id}`, 10, 600, { failClosed: true });
  const ok = await withTx(async (tx) => {
    const good = await checkSecondFactor(tx, session.user.id, code);
    if (good) await tx.query("UPDATE sessions SET mfa_verified = true, reauth_at = now() WHERE id = $1", [session.id]);
    return good;
  });
  if (!ok) throw unauthorized("That code is not valid.");
  await audit(db, { id: session.user.id, email: session.user.email, role: session.user.role, ip }, "auth.staff.mfa_ok", { type: "user", id: session.user.id });
}

export async function beginMfaEnrollment(session: ResolvedSession) {
  if (session.user.mfa_enabled) throw conflict("Two-factor authentication is already enabled.");
  const secret = newTotpSecret();
  await db.query("UPDATE users SET mfa_secret_enc = $2, mfa_last_step = NULL WHERE id = $1", [session.user.id, encryptSecret(secret)]);
  const label = encodeURIComponent(`Store admin:${session.user.email}`);
  return { secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent("Store admin")}&digits=6&period=30` };
}

export async function confirmMfaEnrollment(session: ResolvedSession, code: string, ip?: string | null) {
  const codes = newRecoveryCodes();
  await withTx(async (tx) => {
    const r = await tx.query("SELECT mfa_secret_enc FROM users WHERE id = $1 FOR UPDATE", [session.user.id]);
    if (!r.rows[0]?.mfa_secret_enc) throw badRequest("Start enrolment first.");
    const step = verifyTotp(decryptSecret(r.rows[0].mfa_secret_enc), code.trim());
    if (step == null) throw badRequest("That code is not valid. Check your authenticator app's clock and try again.");
    await tx.query("UPDATE users SET mfa_enabled = true, mfa_last_step = $2, mfa_recovery_hashes = $3 WHERE id = $1", [session.user.id, step, codes.hashes]);
    await tx.query("UPDATE sessions SET mfa_verified = true, reauth_at = now() WHERE id = $1", [session.id]);
    await audit(tx, { id: session.user.id, email: session.user.email, role: session.user.role, ip }, "auth.mfa.enrolled", { type: "user", id: session.user.id });
  });
  return { recoveryCodes: codes.plain };
}

/** Re-enter password (+ TOTP when enrolled). Stamps the session so sensitive actions can require a fresh check. */
export async function reauthenticate(session: ResolvedSession, password: string, totp: string | undefined, ip?: string | null) {
  await rateLimit(`reauth:${session.user.id}`, 8, 600, { failClosed: true });
  const r = await db.query("SELECT password_hash, mfa_enabled FROM users WHERE id = $1", [session.user.id]);
  const u = r.rows[0];
  if (!(await verifyPassword(password, u?.password_hash))) throw unauthorized("Password is incorrect.");
  await withTx(async (tx) => {
    if (u.mfa_enabled) {
      if (!totp || !(await checkSecondFactor(tx, session.user.id, totp))) throw unauthorized("Authentication code is not valid.");
    }
    await tx.query("UPDATE sessions SET reauth_at = now() WHERE id = $1", [session.id]);
  });
  await audit(db, { id: session.user.id, email: session.user.email, role: session.user.role, ip }, "auth.reauth", { type: "user", id: session.user.id });
}

export const REAUTH_WINDOW_SEC = 5 * 60;
export function assertRecentReauth(session: ResolvedSession, maxAgeSec = REAUTH_WINDOW_SEC) {
  const t = session.reauth_at ? new Date(session.reauth_at).getTime() : 0;
  if (Date.now() - t > maxAgeSec * 1000) throw new AppError("reauth_required", "Please re-enter your password and authentication code to continue.", 403);
}

// ── Owner / staff management ───────────────────────────────
export async function createStaffUser(actor: Actor, input: { email: string; password: string; name?: string; role: string }) {
  if (!isStaffRole(input.role)) throw badRequest("Invalid staff role.");
  assertEmail(input.email);
  const problem = passwordProblem(input.password, input.email);
  if (problem) throw badRequest(problem, undefined, "weak_password");
  const hash = await hashPassword(input.password);
  return withTx(async (tx) => {
    try {
      const r = await tx.query(`INSERT INTO users(email, password_hash, name, role) VALUES ($1,$2,$3,$4) RETURNING id`, [normEmail(input.email), hash, input.name ?? null, input.role]);
      await audit(tx, actor, "users.staff.create", { type: "user", id: r.rows[0].id }, { email: normEmail(input.email), role: input.role });
      return { id: r.rows[0].id as string };
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict("A user with this email already exists.", "email_taken");
      throw e;
    }
  });
}

export async function setStaffRole(actor: Actor, userId: string, role: string) {
  if (!isStaffRole(role)) throw badRequest("Invalid staff role.");
  await withTx(async (tx) => {
    const cur = (await tx.query("SELECT role FROM users WHERE id = $1 FOR UPDATE", [userId])).rows[0];
    if (!cur) throw badRequest("User not found.");
    if (cur.role === "owner" && role !== "owner") {
      const owners = (await tx.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner' AND status = 'active'")).rows[0].n;
      if (owners <= 1) throw forbidden("You cannot demote the last owner.");
    }
    await tx.query("UPDATE users SET role = $2 WHERE id = $1", [userId, role]);
    await audit(tx, actor, "users.role.change", { type: "user", id: userId }, { from: cur.role, to: role });
  });
  await destroyAllSessions(userId);
}

export async function disableUser(actor: Actor, userId: string) {
  await withTx(async (tx) => {
    const cur = (await tx.query("SELECT role FROM users WHERE id = $1 FOR UPDATE", [userId])).rows[0];
    if (!cur) throw badRequest("User not found.");
    if (cur.role === "owner") {
      const owners = (await tx.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner' AND status = 'active'")).rows[0].n;
      if (owners <= 1) throw forbidden("You cannot disable the last owner.");
    }
    await tx.query("UPDATE users SET status = 'disabled' WHERE id = $1", [userId]);
    await audit(tx, actor, "users.disable", { type: "user", id: userId });
  });
  await destroyAllSessions(userId);
}

/** CLI-only: secure first-owner setup. There is no default or hard-coded admin account anywhere. */
export async function createOwner(input: { email: string; password: string; name?: string }) {
  const existing = (await db.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner'")).rows[0].n;
  if (existing > 0) throw conflict("An owner already exists. Use the Users page in /admin to add staff.");
  return createStaffUser({ id: null, email: "cli", role: "system" }, { ...input, role: "owner" });
}

/** Customer-initiated account deletion: anonymise PII, keep order records (tax/accounting retention reviewed by owner). */
export async function deleteCustomerAccount(userId: string, ip?: string | null) {
  await withTx(async (tx) => {
    const u = (await tx.query("SELECT email, role FROM users WHERE id = $1 FOR UPDATE", [userId])).rows[0];
    if (!u || u.role !== "customer") throw forbidden("Only customer accounts can be deleted here.");
    const anon = `deleted+${userId}@deleted.invalid`;
    await tx.query(
      `UPDATE users SET email = $2, name = NULL, phone = NULL, password_hash = NULL, status = 'deleted', deleted_at = now(),
              birth_month = NULL, referral_code = NULL, mfa_enabled = false, mfa_secret_enc = NULL WHERE id = $1`,
      [userId, anon],
    );
    await tx.query("DELETE FROM addresses WHERE user_id = $1", [userId]);
    await tx.query("DELETE FROM wishlist_items WHERE user_id = $1", [userId]);
    await tx.query("DELETE FROM saved_routines WHERE user_id = $1", [userId]);
    await tx.query("DELETE FROM replenishment_reminders WHERE user_id = $1", [userId]);
    await tx.query("DELETE FROM carts WHERE user_id = $1", [userId]);
    await tx.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    // Orders keep the contact snapshot for statutory records until the configured retention review; mark detached.
    await tx.query("UPDATE orders SET user_id = NULL WHERE user_id = $1", [userId]);
    await tx.query(
      `INSERT INTO consent_records(user_id, subject, channel, purpose, status, source, ip)
       SELECT NULL, $2, 'email', p, 'withdrawn', 'account_deleted', $3 FROM unnest(ARRAY['marketing','abandoned_checkout','back_in_stock','replenishment','birthday']) AS p`,
      [userId, normEmail(u.email), ip ?? null],
    );
    await audit(tx, { id: userId, ip }, "account.delete", { type: "user", id: userId });
  });
}
