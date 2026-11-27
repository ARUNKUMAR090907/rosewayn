import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { dispatch } from "@/server/router";
import { setupDb, teardownDb, staff, customer } from "./helpers";
import { createSession } from "@/lib/session";
import { createAdminInvitation } from "@/server/admin-auth";
import { getStorageProvider } from "@/server/storage/index";
import { getEmailProvider, MockEmailProvider } from "@/server/email/index";

beforeEach(setupDb);
afterAll(teardownDb);

const ORIGIN = "http://localhost:3000";

async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { origin: ORIGIN, host: "localhost:3000" };
  if (body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(ORIGIN + "/api" + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await dispatch(req, path.split("?")[0].split("/").filter(Boolean));
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, res };
}

describe("Admin Code-Only Registration & OTP Flow", () => {
  it("rejects admin registration validation without a valid code", async () => {
    const res = await call("POST", "/admin/auth/register/validate", {
      code: "MB-INVALID-CODE-000",
      email: "newadmin@example.com",
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe("invalid_invite_code");
  });

  it("rejects registration when code is expired", async () => {
    const inv = await createAdminInvitation(db, null, {
      email: "expired@example.com",
      expiresInDays: -1, // Expired yesterday
    });
    const res = await call("POST", "/admin/auth/register/validate", {
      code: inv.code,
      email: "expired@example.com",
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe("invalid_invite_code");
  });

  it("validates legitimate code and delivers 6-digit OTP email", async () => {
    const email = "invited-admin@example.com";
    const inv = await createAdminInvitation(db, null, { email, role: "owner", expiresInDays: 7 });

    const val = await call("POST", "/admin/auth/register/validate", { code: inv.code, email });
    expect(val.status).toBe(200);
    expect(val.json.role).toBe("owner");

    // Request OTP
    const otpRes = await call("POST", "/admin/auth/register/send-otp", {
      code: inv.code,
      email,
      name: "Priya Sharma",
    });
    expect(otpRes.status).toBe(200);

    // Verify OTP was stored in email_otps table
    const otpRow = (await db.query("SELECT * FROM email_otps WHERE lower(email) = lower($1) AND verified_at IS NULL", [email])).rows[0];
    expect(otpRow).toBeDefined();
    expect(otpRow.attempts_left).toBe(5);
  });

  it("rejects incorrect OTP with attempt count decremented", async () => {
    const email = "test-otp-fail@example.com";
    const inv = await createAdminInvitation(db, null, { email, role: "catalog_manager" });

    await call("POST", "/admin/auth/register/send-otp", { code: inv.code, email, name: "Admin Fail" });

    const completeRes = await call("POST", "/admin/auth/register/complete", {
      code: inv.code,
      email,
      name: "Admin Fail",
      password: "CorrectHorse-Battery-99!",
      otp: "000000", // Wrong OTP
    });

    expect(completeRes.status).toBe(400);
    expect(completeRes.json.error.code).toBe("otp_invalid");

    const updatedOtp = (await db.query("SELECT attempts_left FROM email_otps WHERE lower(email) = lower($1)", [email])).rows[0];
    expect(updatedOtp.attempts_left).toBe(4);
  });

  it("completes registration with correct OTP and permanently consumes the invitation code", async () => {
    const email = "new-owner@example.com";
    const inv = await createAdminInvitation(db, null, { email, role: "owner" });

    // Spy/capture generated OTP from MockEmailProvider
    const emailProvider = getEmailProvider() as MockEmailProvider;
    const initialCount = emailProvider.sentMessages?.length || 0;

    await call("POST", "/admin/auth/register/send-otp", { code: inv.code, email, name: "Ananya Roy" });

    const sent = emailProvider.sentMessages[emailProvider.sentMessages.length - 1];
    expect(sent).toBeDefined();
    expect(sent.to).toBe(email);
    const otpMatch = sent.subject.match(/\b\d{6}\b/) || sent.text?.match(/\b\d{6}\b/);
    expect(otpMatch).toBeDefined();
    const otp = otpMatch![0];

    // Complete registration
    const comp = await call("POST", "/admin/auth/register/complete", {
      code: inv.code,
      email,
      name: "Ananya Roy",
      password: "ComplexPassword#2026",
      otp,
    });

    expect(comp.status).toBe(200);
    expect(comp.json.user.email).toBe(email);
    expect(comp.json.user.role).toBe("owner");

    // Verify user exists in database and password is encrypted
    const userRow = (await db.query("SELECT * FROM users WHERE lower(email) = lower($1)", [email])).rows[0];
    expect(userRow).toBeDefined();
    expect(userRow.role).toBe("owner");
    expect(userRow.password_hash).toMatch(/^scrypt\$/);

    // Verify invitation is marked consumed
    const invRow = (await db.query("SELECT consumed_at, consumed_by_user_id FROM admin_invitations WHERE id = $1", [inv.id])).rows[0];
    expect(invRow.consumed_at).not.toBeNull();
    expect(invRow.consumed_by_user_id).toBe(userRow.id);

    // Reusing the same code must now be rejected
    const reuse = await call("POST", "/admin/auth/register/validate", { code: inv.code, email: "another@example.com" });
    expect(reuse.status).toBe(400);
    expect(reuse.json.error.code).toBe("invalid_invite_code");
  });
});

describe("Public Health Endpoint & Service Readiness", () => {
  it("GET /api/health returns healthy status without exposing secrets", async () => {
    const res = await call("GET", "/health");
    expect(res.status).toBe(200);
    expect(res.json.status).toBe("healthy");
    expect(res.json.services.database.status).toBe("connected");
    expect(res.json.services.storage.status).toBe("connected");
    expect(res.text).not.toContain("postgres://");
    expect(res.text).not.toContain("password");
    expect(res.text).not.toContain("secret");
  });
});

describe("Storage Provider Abstraction", () => {
  it("storage provider saves and deletes files cleanly", async () => {
    const provider = getStorageProvider();
    const testKey = "11112222333344445555666677778888.webp";
    const testData = Buffer.from("test image data");

    const up = await provider.upload(testKey, testData, "image/webp", false);
    expect(up.key).toBe(testKey);

    const down = await provider.download(testKey, false);
    expect(down).toBeDefined();
    expect(down?.data.equals(testData)).toBe(true);

    const signed = await provider.getSignedUrl(testKey, 300);
    expect(signed).toContain(testKey);

    await provider.delete(testKey, false);
    const after = await provider.download(testKey, false);
    expect(after).toBeNull();
  });
});

describe("Admin Dashboard & Operations Enhancements", () => {
  const adminCookie = async (u: { id: string }, reauth = false) => {
    const s = await createSession(db, u.id, "admin", { mfaVerified: true });
    if (reauth) await db.query("UPDATE sessions SET reauth_at = now() WHERE user_id = $1", [u.id]);
    return `mb_admin=${s.token}`;
  };

  async function authCall(method: string, path: string, cookie: string, body?: unknown) {
    const headers: Record<string, string> = { origin: ORIGIN, host: "localhost:3000", cookie };
    if (body !== undefined) headers["content-type"] = "application/json";
    const req = new Request(ORIGIN + "/api" + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const res = await dispatch(req, path.split("?")[0].split("/").filter(Boolean));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  }

  it("returns dashboard analytics including recentOrders, recentActivity, and dailyTrends", async () => {
    const owner = await staff("owner", "dash-owner@example.com");
    const cookie = await adminCookie(owner);
    const res = await authCall("GET", "/admin/dashboard", cookie);
    expect(res.status).toBe(200);
    expect(res.json).toHaveProperty("confirmedRevenuePaise");
    expect(res.json).toHaveProperty("ordersByStatus");
    expect(res.json).toHaveProperty("catalogStats");
    expect(Array.isArray(res.json.dailyTrends)).toBe(true);
    expect(Array.isArray(res.json.recentOrders)).toBe(true);
    expect(Array.isArray(res.json.recentActivity)).toBe(true);
  });

  it("returns paginated orders and safe customer profile details", async () => {
    const owner = await staff("owner", "ops-owner@example.com");
    const cookie = await adminCookie(owner);
    const custId = await customer("cust-profile@example.com");

    const ordersRes = await authCall("GET", "/admin/orders?page=1&sort=newest", cookie);
    expect(ordersRes.status).toBe(200);
    expect(Array.isArray(ordersRes.json.orders)).toBe(true);
    expect(ordersRes.json.page).toBe(1);
    expect(typeof ordersRes.json.total).toBe("number");
    expect(typeof ordersRes.json.totalPages).toBe("number");

    const profRes = await authCall("GET", `/admin/customers/${custId}`, cookie);
    expect(profRes.status).toBe(200);
    expect(profRes.json.customer.email).toBe("cust-profile@example.com");
    expect(profRes.json.customer).not.toHaveProperty("password_hash");
    expect(Array.isArray(profRes.json.orders)).toBe(true);
  });

  it("updates staff role via PATCH (not PUT)", async () => {
    const owner = await staff("owner", "role-owner@example.com");
    const mgr = await staff("order_manager", "role-mgr@example.com");
    const cookie = await adminCookie(owner, true);

    const putRes = await authCall("PUT", `/admin/users/${mgr.id}/role`, cookie, { role: "catalog_manager" });
    expect(putRes.status).toBe(405);

    const patchRes = await authCall("PATCH", `/admin/users/${mgr.id}/role`, cookie, { role: "catalog_manager" });
    expect(patchRes.status).toBe(200);
    const updated = (await db.query("SELECT role FROM users WHERE id = $1", [mgr.id])).rows[0];
    expect(updated.role).toBe("catalog_manager");
  });
});
