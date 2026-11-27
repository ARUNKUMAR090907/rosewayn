import { db, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { signToken, verifySignedToken } from "@/lib/crypto";
import { badRequest } from "@/lib/errors";
import { getAllSettings } from "./settings";

export type Channel = "email" | "sms" | "whatsapp";
export type ConsentPurpose = "marketing" | "abandoned_checkout" | "back_in_stock" | "replenishment" | "birthday";
export type JobPurpose = "transactional" | ConsentPurpose;
export const CONSENT_PURPOSES: ConsentPurpose[] = ["marketing", "abandoned_checkout", "back_in_stock", "replenishment", "birthday"];

export const CONSENT_TEXT_VERSION = "2026-11-v1";
const norm = (s: string) => s.trim().toLowerCase();

export async function recordConsent(d: Db, c: { userId?: string | null; subject: string; channel?: Channel; purpose: ConsentPurpose; status: "granted" | "withdrawn"; source: string; ip?: string | null }) {
  await d.query(
    `INSERT INTO consent_records(user_id, subject, channel, purpose, status, source, text_version, ip) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [c.userId ?? null, norm(c.subject), c.channel ?? "email", c.purpose, c.status, c.source, CONSENT_TEXT_VERSION, c.ip ?? null],
  );
}

export async function currentConsent(d: Db, subject: string, channel: Channel, purpose: ConsentPurpose): Promise<"granted" | "withdrawn" | null> {
  const r = await d.query("SELECT status FROM consent_records WHERE subject = $1 AND channel = $2 AND purpose = $3 ORDER BY id DESC LIMIT 1", [norm(subject), channel, purpose]);
  return r.rows[0]?.status ?? null;
}
export async function isSuppressed(d: Db, channel: Channel, address: string) {
  return (await d.query("SELECT 1 FROM suppression_list WHERE channel = $1 AND address_lower = $2", [channel, norm(address)])).rows.length > 0;
}

/** Consent AND not suppressed. The single gate every non-transactional message must pass. */
export async function canContact(d: Db, subject: string, channel: Channel, purpose: JobPurpose): Promise<{ ok: boolean; reason?: "no_consent" | "suppressed" }> {
  if (await isSuppressed(d, channel, subject)) return { ok: false, reason: "suppressed" };
  if (purpose === "transactional") return { ok: true };
  if ((await currentConsent(d, subject, channel, purpose)) !== "granted") return { ok: false, reason: "no_consent" };
  return { ok: true };
}

export function unsubscribeToken(subject: string, channel: Channel = "email") {
  return signToken({ s: norm(subject), c: channel }, 180 * 86400);
}
export async function unsubscribeByToken(token: string, ip?: string | null) {
  const t = verifySignedToken<{ s: string; c: Channel }>(token);
  if (!t) throw badRequest("This unsubscribe link is invalid or has expired.");
  for (const purpose of CONSENT_PURPOSES) await recordConsent(db, { subject: t.s, channel: t.c, purpose, status: "withdrawn", source: "unsubscribe_link", ip });
  await db.query(`UPDATE back_in_stock_signups SET status = 'cancelled' WHERE email_lower = $1 AND status = 'active'`, [t.s]);
  await db.query(
    `UPDATE notification_jobs SET status = 'cancelled', processed_at = now() WHERE lower(recipient) = $1 AND status = 'queued' AND purpose <> 'transactional'`,
    [t.s],
  );
  return { subject: t.s };
}

export type JobInput = {
  channel?: Channel; purpose: JobPurpose; recipient: string; userId?: string | null; template: string;
  payload?: Record<string, unknown>; dedupeKey?: string; scheduledFor?: Date;
};

/** Create a job. Consent/suppression/frequency are evaluated now and again at dispatch time. */
export async function enqueue(d: Db, j: JobInput): Promise<{ id: string | null; status: string }> {
  const channel = j.channel ?? "email";
  if (j.dedupeKey) {
    const ex = await d.query("SELECT id, status FROM notification_jobs WHERE dedupe_key = $1", [j.dedupeKey]);
    if (ex.rows[0]) return ex.rows[0];
  }
  let status = "queued";
  const gate = await canContact(d, j.recipient, channel, j.purpose);
  if (!gate.ok) status = gate.reason === "suppressed" ? "blocked_suppressed" : "blocked_no_consent";
  else if (j.purpose !== "transactional" && (await overFrequency(d, j.recipient, j.purpose))) status = "blocked_frequency";
  const r = await d.query(
    `INSERT INTO notification_jobs(channel, purpose, recipient, user_id, template, payload, status, dedupe_key, scheduled_for)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [channel, j.purpose, norm(j.recipient), j.userId ?? null, j.template, JSON.stringify(j.payload ?? {}), status, j.dedupeKey ?? null, j.scheduledFor ?? new Date()],
  );
  return { id: r.rows[0].id, status };
}

async function overFrequency(d: Db, recipient: string, purpose: JobPurpose) {
  const s = (await getAllSettings(d)).retention;
  const max = purpose === "abandoned_checkout" ? s.abandoned_max_reminders : 3;
  const r = await d.query(
    `SELECT count(*)::int AS n FROM notification_jobs WHERE lower(recipient) = $1 AND purpose = $2 AND status IN ('queued','held_no_provider','handed_to_provider')
        AND created_at > now() - make_interval(hours => $3)`,
    [norm(recipient), purpose, s.min_gap_hours],
  );
  return r.rows[0].n >= Math.max(max, 1);
}

// ── Providers ─────────────────────────────────────────────
export interface NotificationProvider {
  name: string;
  /** Resolve with the provider's message id once the provider ACCEPTED the message. Acceptance is not delivery. */
  send(job: { id: string; channel: Channel; recipient: string; template: string; payload: any; unsubscribeUrl?: string }): Promise<{ providerMessageId: string }>;
}
const providers = new Map<string, NotificationProvider>();
export const registerProvider = (p: NotificationProvider) => providers.set(p.name, p);
export const clearProviders = () => providers.clear();

/** Process due jobs. With no provider configured, jobs are marked `held_no_provider` — never "sent". */
export async function dispatchDue(d: Db = db, limit = 50) {
  const cfg = (await getAllSettings(d)).notifications;
  const provider = cfg.provider === "none" ? null : providers.get(cfg.provider) ?? null;
  const jobs = (await d.query(`SELECT * FROM notification_jobs WHERE status IN ('queued','held_no_provider') AND scheduled_for <= now() ORDER BY scheduled_for LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit])).rows;
  const out = { handed: 0, held: 0, blocked: 0, failed: 0 };
  for (const j of jobs) {
    const gate = await canContact(d, j.recipient, j.channel, j.purpose);
    if (!gate.ok) {
      await d.query("UPDATE notification_jobs SET status = $2, processed_at = now() WHERE id = $1", [j.id, gate.reason === "suppressed" ? "blocked_suppressed" : "blocked_no_consent"]);
      out.blocked++;
      continue;
    }
    if (!provider) {
      await d.query("UPDATE notification_jobs SET status = 'held_no_provider', processed_at = now() WHERE id = $1", [j.id]);
      out.held++;
      continue;
    }
    try {
      const res = await provider.send({ id: j.id, channel: j.channel, recipient: j.recipient, template: j.template, payload: j.payload, unsubscribeUrl: j.purpose === "transactional" ? undefined : `/unsubscribe?token=${unsubscribeToken(j.recipient, j.channel)}` });
      await d.query("UPDATE notification_jobs SET status = 'handed_to_provider', provider_message_id = $2, attempts = attempts + 1, processed_at = now() WHERE id = $1", [j.id, res.providerMessageId]);
      out.handed++;
    } catch (e: any) {
      await d.query("UPDATE notification_jobs SET status = 'failed', attempts = attempts + 1, last_error = $2, processed_at = now() WHERE id = $1", [j.id, String(e?.message || e).slice(0, 300)]);
      out.failed++;
    }
  }
  return out;
}

// ── Back in stock ─────────────────────────────────────────
export async function signupBackInStock(d: Db, input: { variantId: string; email: string; userId?: string | null; ip?: string | null }) {
  const email = norm(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw badRequest("Enter a valid email address.");
  const v = await d.query("SELECT v.id, v.on_hand - v.reserved AS avail FROM variants v WHERE v.id = $1 AND v.is_active", [input.variantId]);
  if (!v.rows[0]) throw badRequest("That item does not exist.");
  await recordConsent(d, { userId: input.userId, subject: email, purpose: "back_in_stock", status: "granted", source: "back_in_stock_form", ip: input.ip });
  await d.query(
    `INSERT INTO back_in_stock_signups(variant_id, email_lower, user_id) VALUES ($1,$2,$3) ON CONFLICT (variant_id, email_lower) WHERE status = 'active' DO NOTHING`,
    [input.variantId, email, input.userId ?? null],
  );
  return { ok: true };
}

/** Called when a variant goes from 0 → >0 available. Creates jobs only; delivery is the provider's job. */
export async function queueBackInStock(d: Db, variantId: string) {
  const subs = (await d.query(`SELECT s.id, s.email_lower, s.user_id, p.name AS product_name, p.slug, v.name AS variant_name
      FROM back_in_stock_signups s JOIN variants v ON v.id = s.variant_id JOIN products p ON p.id = v.product_id WHERE s.variant_id = $1 AND s.status = 'active'`, [variantId])).rows;
  for (const s of subs) {
    await enqueue(d, { purpose: "back_in_stock", recipient: s.email_lower, userId: s.user_id, template: "back_in_stock", payload: { product: s.product_name, variant: s.variant_name, slug: s.slug }, dedupeKey: `bis:${s.id}` });
    await d.query("UPDATE back_in_stock_signups SET status = 'notified', notified_at = now() WHERE id = $1", [s.id]);
  }
}

// ── Retention schedulers (create jobs only; gated by settings + consent) ──
export async function scheduleAbandonedCheckoutReminders(d: Db = db) {
  const s = await getAllSettings(d);
  if (!s.retention.abandoned_checkout_enabled || s.retention.abandoned_max_reminders < 1) return { queued: 0 };
  const rows = (
    await d.query(
      `SELECT o.id, o.email, o.number FROM orders o
        WHERE o.status IN ('pending_payment','expired') AND o.payment_status = 'unpaid'
          AND o.created_at < now() - make_interval(mins => $1) AND o.created_at > now() - interval '3 days'
          AND NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.order_id = o.id AND a.status IN ('submitted','verified','late_pending_review'))`,
      [s.retention.abandoned_delay_minutes],
    )
  ).rows;
  let queued = 0;
  for (const o of rows) {
    const r = await enqueue(d, { purpose: "abandoned_checkout", recipient: o.email, template: "abandoned_checkout", payload: { orderNumber: o.number }, dedupeKey: `abandoned:${o.id}` });
    if (r.status === "queued") queued++;
  }
  return { queued };
}

export async function scheduleReplenishmentReminders(d: Db = db) {
  const s = await getAllSettings(d);
  if (!s.retention.replenishment_enabled) return { queued: 0 };
  const rows = (await d.query(`SELECT r.id, r.user_id, r.interval_days, u.email, p.name AS product_name, p.slug, v.name AS variant_name
      FROM replenishment_reminders r JOIN users u ON u.id = r.user_id AND u.status = 'active' JOIN variants v ON v.id = r.variant_id JOIN products p ON p.id = v.product_id
     WHERE r.is_active AND r.next_due_at <= now()`)).rows;
  let queued = 0;
  for (const r of rows) {
    const res = await enqueue(d, { purpose: "replenishment", recipient: r.email, userId: r.user_id, template: "replenishment", payload: { product: r.product_name, variant: r.variant_name, slug: r.slug }, dedupeKey: `repl:${r.id}:${new Date().toISOString().slice(0, 10)}` });
    await d.query("UPDATE replenishment_reminders SET next_due_at = now() + make_interval(days => $2) WHERE id = $1", [r.id, r.interval_days]);
    if (res.status === "queued") queued++;
  }
  return { queued };
}

export async function scheduleBirthdayOffers(d: Db = db) {
  const s = await getAllSettings(d);
  if (!s.retention.birthday_enabled) return { queued: 0 };
  const month = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", month: "numeric" }).format(new Date()));
  const year = new Date().getUTCFullYear();
  const users = (await d.query("SELECT id, email FROM users WHERE status = 'active' AND role = 'customer' AND birth_month = $1", [month])).rows;
  let queued = 0;
  for (const u of users) {
    const r = await enqueue(d, { purpose: "birthday", recipient: u.email, userId: u.id, template: "birthday_offer", payload: {}, dedupeKey: `bday:${u.id}:${year}` });
    if (r.status === "queued") queued++;
  }
  return { queued };
}

// ── Admin: consent & suppression ──────────────────────────
export async function addSuppression(d: Db, actor: Actor, channel: Channel, address: string, reason: string) {
  await d.query(`INSERT INTO suppression_list(channel, address_lower, reason, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (channel, address_lower) DO NOTHING`, [channel, norm(address), reason, actor.id]);
  await d.query(`UPDATE notification_jobs SET status = 'cancelled', processed_at = now() WHERE lower(recipient) = $1 AND status = 'queued' AND purpose <> 'transactional'`, [norm(address)]);
  await audit(d, actor, "suppression.add", { type: "suppression", id: norm(address) }, { channel, reason });
}
export async function removeSuppression(d: Db, actor: Actor, id: string) {
  await d.query("DELETE FROM suppression_list WHERE id = $1", [id]);
  await audit(d, actor, "suppression.remove", { type: "suppression", id });
}
export async function listConsent(d: Db = db, q?: string) {
  const params: unknown[] = [];
  const where = q ? (params.push(`%${q.toLowerCase()}%`), "WHERE subject LIKE $1") : "";
  return (await d.query(
    `SELECT DISTINCT ON (subject, channel, purpose) subject, channel, purpose, status, source, created_at FROM consent_records ${where} ORDER BY subject, channel, purpose, id DESC LIMIT 500`, params)).rows;
}
export async function adminWithdrawConsent(d: Db, actor: Actor, subject: string, purpose: ConsentPurpose) {
  await recordConsent(d, { subject, purpose, status: "withdrawn", source: `admin:${actor.email ?? actor.id}` });
  await audit(d, actor, "consent.withdraw", { type: "consent", id: norm(subject) }, { purpose });
}
export async function listJobs(d: Db = db, limit = 200) {
  return (await d.query("SELECT id, channel, purpose, recipient, template, status, attempts, last_error, scheduled_for, created_at, processed_at FROM notification_jobs ORDER BY created_at DESC LIMIT $1", [limit])).rows;
}
