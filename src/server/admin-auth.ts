import crypto from "node:crypto";
import { db, withTx, one, isUniqueViolation, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { hashPassword, sha256Hex, timingSafeEq, passwordProblem } from "@/lib/crypto";
import { AppError, badRequest, conflict, notFound, unauthorized } from "@/lib/errors";
import { audit, type Actor } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { assertEmail, normEmail } from "./auth";
import { getEmailProvider, renderAdminVerificationEmail } from "./email/index";

export type AdminRole = "owner" | "catalog_manager" | "order_manager";

export function generateInvitationCode(): string {
  const bytes = crypto.randomBytes(9);
  const part1 = bytes.subarray(0, 3).toString("hex").toUpperCase();
  const part2 = bytes.subarray(3, 6).toString("hex").toUpperCase();
  const part3 = bytes.subarray(6, 9).toString("hex").toUpperCase();
  return `MB-${part1}-${part2}-${part3}`;
}

export async function createAdminInvitation(
  d: Db,
  actor: Actor | null,
  opts: { email?: string | null; role?: AdminRole; expiresInDays?: number },
) {
  const role = opts.role || "owner";
  const days = opts.expiresInDays || 7;
  const email = opts.email ? normEmail(opts.email) : null;
  if (email) assertEmail(email);

  const code = generateInvitationCode();
  const codeHash = sha256Hex(code);
  const expiresAt = new Date(Date.now() + days * 86400_000);

  const r = await d.query(
    `INSERT INTO admin_invitations(email, code_hash, role, expires_at, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [email, codeHash, role, expiresAt, actor?.id ?? null],
  );

  if (actor) {
    await audit(d, actor, "admin.invitation.create", { type: "admin_invitation", id: r.rows[0].id }, { email, role, expiresInDays: days });
  }

  return { id: r.rows[0].id as string, code, email, role, expiresAt };
}

export async function validateAdminInvitation(d: Db, code: string, email: string) {
  assertEmail(email);
  const cleanCode = code.trim().toUpperCase();
  if (!cleanCode) throw badRequest("Admin registration code is required.");

  const codeHash = sha256Hex(cleanCode);
  const inv = await one(
    d,
    `SELECT * FROM admin_invitations 
     WHERE code_hash = $1 
       AND consumed_at IS NULL 
       AND revoked_at IS NULL 
       AND expires_at > now()`,
    [codeHash],
  );

  if (!inv) {
    throw badRequest("Invalid or expired registration code. Check the code or contact the administrator.", undefined, "invalid_invite_code");
  }

  // If the invitation was bound to a specific email, verify match
  if (inv.email && normEmail(inv.email) !== normEmail(email)) {
    throw badRequest("This invitation code is assigned to a different email address.", undefined, "email_mismatch");
  }

  // Verify email is not already taken by an active user
  const existing = await one(d, "SELECT id FROM users WHERE lower(email) = lower($1) AND status <> 'deleted'", [normEmail(email)]);
  if (existing) {
    throw conflict("An account with this email address already exists. Please sign in instead.", "email_taken");
  }

  return inv;
}

export async function sendAdminVerificationOtp(d: Db, input: { code: string; email: string; name?: string; ip?: string | null }) {
  await rateLimit(`admin-otp-send:ip:${input.ip ?? "anon"}`, 10, 600, { failClosed: true });
  await rateLimit(`admin-otp-send:email:${normEmail(input.email)}`, 5, 600, { failClosed: true });

  await validateAdminInvitation(d, input.code, input.email);

  const email = normEmail(input.email);
  const otp = crypto.randomInt(100000, 999999).toString();
  const otpHash = sha256Hex(otp);
  const expiresAt = new Date(Date.now() + 10 * 60_000); // 10 minutes

  // Expire any existing unverified OTP for this email
  await d.query(
    `UPDATE email_otps SET verified_at = now() 
     WHERE lower(email) = lower($1) AND purpose = 'admin_registration' AND verified_at IS NULL`,
    [email],
  );

  await d.query(
    `INSERT INTO email_otps(email, otp_hash, purpose, attempts_left, expires_at)
     VALUES ($1,$2,'admin_registration',5,$3)`,
    [email, otpHash, expiresAt],
  );

  const emailContent = renderAdminVerificationEmail({
    adminName: input.name,
    otp,
    expiresInMinutes: 10,
  });

  const provider = getEmailProvider();
  const res = await provider.send({
    to: email,
    subject: emailContent.subject,
    html: emailContent.html,
    text: emailContent.text,
  });

  if (!res.ok) {
    console.error("[Admin OTP Send Failed]", res.error);
    throw new AppError("email_delivery_failed", `Could not send verification email: ${res.error || "delivery error"}`, 502);
  }

  return { ok: true, expiresInMinutes: 10 };
}

export async function completeAdminRegistration(
  input: {
    code: string;
    email: string;
    name: string;
    password: string;
    otp: string;
  },
  ctx: { ip?: string | null; ua?: string | null } = {},
) {
  assertEmail(input.email);
  const email = normEmail(input.email);
  const name = input.name.trim();
  if (!name || name.length < 2) throw badRequest("Enter your full administrator name.");

  const problem = passwordProblem(input.password, email);
  if (problem) throw badRequest(problem, undefined, "weak_password");

  await rateLimit(`admin-register:ip:${ctx.ip ?? "anon"}`, 8, 600, { failClosed: true });
  await rateLimit(`admin-register:email:${email}`, 5, 600, { failClosed: true });

  // 1. Verify OTP and decrement attempts immediately on error (persisted outside rollback)
  const otpRow = await one(
    db,
    `SELECT * FROM email_otps 
     WHERE lower(email) = lower($1) 
       AND purpose = 'admin_registration' 
       AND verified_at IS NULL 
     ORDER BY created_at DESC LIMIT 1`,
    [email],
  );

  if (!otpRow || new Date(otpRow.expires_at) < new Date()) {
    throw badRequest("Verification code has expired. Request a new OTP.", undefined, "otp_expired");
  }
  if (otpRow.attempts_left <= 0) {
    throw badRequest("Too many incorrect attempts. Request a new verification code.", undefined, "otp_locked");
  }

  const cleanOtp = input.otp.trim();
  const providedHash = sha256Hex(cleanOtp);
  const matches = timingSafeEq(otpRow.otp_hash, providedHash);

  if (!matches) {
    await db.query("UPDATE email_otps SET attempts_left = attempts_left - 1 WHERE id = $1", [otpRow.id]);
    const left = otpRow.attempts_left - 1;
    throw badRequest(`Incorrect verification code. ${left} attempt(s) remaining.`, undefined, "otp_invalid");
  }

  return withTx(async (tx) => {
    // 2. Lock and validate invitation
    const codeHash = sha256Hex(input.code.trim().toUpperCase());
    const inv = await one(
      tx,
      `SELECT * FROM admin_invitations 
       WHERE code_hash = $1 
         AND consumed_at IS NULL 
         AND revoked_at IS NULL 
         AND expires_at > now() 
       FOR UPDATE`,
      [codeHash],
    );

    if (!inv) {
      throw badRequest("Invalid, revoked or expired registration code.", undefined, "invalid_invite_code");
    }
    if (inv.email && normEmail(inv.email) !== email) {
      throw badRequest("This invitation code is assigned to a different email address.", undefined, "email_mismatch");
    }

    // 3. Mark OTP verified
    await tx.query("UPDATE email_otps SET verified_at = now() WHERE id = $1", [otpRow.id]);

    // 4. Create administrator user with scrypt password hash
    const passHash = await hashPassword(input.password);
    const userRes = await tx.query(
      `INSERT INTO users(email, password_hash, name, role, status)
       VALUES ($1,$2,$3,$4,'active') RETURNING id, email, role, name`,
      [email, passHash, name, inv.role],
    );
    const newUser = userRes.rows[0];

    // 5. Consume invitation code (single-use)
    await tx.query(
      `UPDATE admin_invitations 
       SET consumed_at = now(), consumed_by_user_id = $2 
       WHERE id = $1`,
      [inv.id, newUser.id],
    );

    await audit(
      tx,
      { id: newUser.id, email: newUser.email, role: newUser.role, ip: ctx.ip },
      "auth.admin.registered",
      { type: "user", id: newUser.id },
      { invitationId: inv.id, role: inv.role },
    );

    return {
      ok: true,
      user: { id: newUser.id, email: newUser.email, role: newUser.role, name: newUser.name },
    };
  });
}
