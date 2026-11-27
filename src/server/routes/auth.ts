import QRCode from "qrcode";
import { z } from "zod";
import { route } from "../router";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { can } from "@/lib/rbac";
import { COOKIE_ADMIN, COOKIE_CUSTOMER, clearCookieHeader, cookieHeader, destroySessionByToken } from "@/lib/session";
import { cookiesOf } from "../guards";
import { beginMfaEnrollment, completeMfaLogin, confirmMfaEnrollment, loginCustomer, loginStaff, reauthenticate, registerCustomer } from "../auth";
import { completeAdminRegistration, sendAdminVerificationOtp, validateAdminInvitation } from "../admin-auth";
import { recordConsent } from "../notifications";

const Email = z.string().trim().max(254);
const Pw = z.string().min(1).max(200);

// ── Customers ──────────────────────────────────────────────
route("POST", "/auth/register", {
  body: z.object({ email: Email, password: Pw, name: z.string().max(100).optional(), phone: z.string().max(20).optional(), marketingConsent: z.boolean().default(false) }),
  rate: { key: "register", limit: 10, windowSec: 3600 },
}, async (c) => {
  const u = await registerCustomer(c.body, { ip: c.ip });
  // Consent is opt-in only and recorded with its source and wording version.
  if (c.body.marketingConsent) await recordConsent(db, { userId: u.id, subject: c.body.email, purpose: "marketing", status: "granted", source: "register_form", ip: c.ip });
  const s = await loginCustomer(c.body.email, c.body.password, { ip: c.ip, ua: c.req.headers.get("user-agent") });
  c.cookies.push(cookieHeader(COOKIE_CUSTOMER, s.token, s.maxAgeSec));
  return { ok: true };
});

route("POST", "/auth/login", { body: z.object({ email: Email, password: Pw }), rate: { key: "login", limit: 40, windowSec: 600 } }, async (c) => {
  const s = await loginCustomer(c.body.email, c.body.password, { ip: c.ip, ua: c.req.headers.get("user-agent") });
  c.cookies.push(cookieHeader(COOKIE_CUSTOMER, s.token, s.maxAgeSec));
  return { ok: true };
});

route("POST", "/auth/logout", {}, async (c) => {
  await destroySessionByToken(cookiesOf(c.req)[COOKIE_CUSTOMER]);
  c.cookies.push(clearCookieHeader(COOKIE_CUSTOMER));
  return { ok: true };
});

route("GET", "/auth/me", { customer: "optional" }, async (c) => {
  if (!c.customer) return { user: null };
  const u = c.customer.user;
  return { user: { id: u.id, email: u.email, name: (u as any).name ?? null } };
});

// ── Staff ──────────────────────────────────────────────────
route("POST", "/admin/auth/login", { anonymousAdmin: true, body: z.object({ email: Email, password: Pw }), rate: { key: "admin-login", limit: 30, windowSec: 600 } }, async (c) => {
  const s = await loginStaff(c.body.email, c.body.password, { ip: c.ip, ua: c.req.headers.get("user-agent") });
  c.cookies.push(cookieHeader(COOKIE_ADMIN, s.token, s.maxAgeSec));
  return { ok: true, next: s.next };
});

route("POST", "/admin/auth/mfa", { staff: true, pendingMfaOk: true, body: z.object({ code: z.string().min(6).max(40) }) }, async (c) => {
  await completeMfaLogin(c.staff.session, c.body.code, c.ip);
  return { ok: true };
});
route("POST", "/admin/auth/mfa/enroll", { staff: true, pendingMfaOk: true }, async (c) => {
  const r = await beginMfaEnrollment(c.staff.session);
  return { ...r, qrSvg: await QRCode.toString(r.otpauthUri, { type: "svg", margin: 1 }) };
});
route("POST", "/admin/auth/mfa/confirm", { staff: true, pendingMfaOk: true, body: z.object({ code: z.string().min(6).max(10) }) }, async (c) => confirmMfaEnrollment(c.staff.session, c.body.code, c.ip));

route("POST", "/admin/auth/reauth", { staff: true, body: z.object({ password: Pw, code: z.string().max(40).optional() }) }, async (c) => {
  await reauthenticate(c.staff.session, c.body.password, c.body.code, c.ip);
  return { ok: true };
});
route("POST", "/admin/auth/logout", { staff: true, pendingMfaOk: true }, async (c) => {
  await destroySessionByToken(cookiesOf(c.req)[COOKIE_ADMIN]);
  c.cookies.push(clearCookieHeader(COOKIE_ADMIN));
  return { ok: true };
});
route("GET", "/admin/me", { staff: true, pendingMfaOk: true }, async (c) => {
  const u = c.staff.session.user;
  const perms = ["catalog:write", "media:write", "inventory:write", "content:write", "promotions:write", "reviews:moderate", "orders:read", "orders:write", "payments:verify", "refunds:record", "customers:read", "consent:manage", "reports:read", "reports:catalog", "export:orders", "export:catalog", "settings:write", "payment_settings:write", "users:manage", "audit:read"] as const;
  return { id: u.id, email: u.email, role: u.role, mfaVerified: c.staff.session.mfa_verified, mfaEnabled: u.mfa_enabled, mfaRequired: env().requireMfa, permissions: perms.filter((p) => can(u.role, p)) };
});

// ── Admin Code-Only Registration & OTP Verification ─────────
route("POST", "/admin/auth/register/validate", {
  anonymousAdmin: true,
  body: z.object({ code: z.string().min(4).max(60), email: Email }),
  rate: { key: "admin-reg-val", limit: 30, windowSec: 600 },
}, async (c) => {
  const inv = await validateAdminInvitation(db, c.body.code, c.body.email);
  return { ok: true, role: inv.role };
});

route("POST", "/admin/auth/register/send-otp", {
  anonymousAdmin: true,
  body: z.object({ code: z.string().min(4).max(60), email: Email, name: z.string().max(100).optional() }),
  rate: { key: "admin-reg-otp", limit: 10, windowSec: 600 },
}, async (c) => {
  return sendAdminVerificationOtp(db, { code: c.body.code, email: c.body.email, name: c.body.name, ip: c.ip });
});

route("POST", "/admin/auth/register/complete", {
  anonymousAdmin: true,
  body: z.object({
    code: z.string().min(4).max(60),
    email: Email,
    name: z.string().min(2).max(100),
    password: Pw,
    otp: z.string().min(6).max(10),
  }),
  rate: { key: "admin-reg-comp", limit: 10, windowSec: 600 },
}, async (c) => {
  return completeAdminRegistration(c.body, { ip: c.ip, ua: c.req.headers.get("user-agent") });
});
