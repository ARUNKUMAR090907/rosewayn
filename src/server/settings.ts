import { z } from "zod";
import { db, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest } from "@/lib/errors";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const uuidOrNull = z.string().uuid().nullable();

export const SETTING_SCHEMAS = {
  brand: z.object({
    name: z.string().min(1).max(60),
    is_temporary: z.boolean(),
    tagline: z.string().max(140),
    logo_media_id: uuidOrNull,
    colors: z.object({ ivory: hex, blush: hex, rose: hex, plum: hex, gold: hex }),
  }),
  announcement: z.object({ enabled: z.boolean(), text: z.string().max(200), href: z.string().max(200) }),
  hero: z.object({
    headline: z.string().max(120), subhead: z.string().max(240),
    video_media_id: uuidOrNull, poster_media_id: uuidOrNull,
    cta_primary_label: z.string().max(40), cta_secondary_label: z.string().max(40),
  }),
  contact: z.object({ email: z.string().max(120), phone: z.string().max(40), address: z.string().max(300), hours: z.string().max(120) }),
  business: z.object({
    legal_name: z.string().max(160), gstin: z.string().max(20), grievance_officer: z.string().max(160),
    licence_notes: z.string().max(400),
  }),
  tax: z.object({ enabled: z.boolean(), inclusive: z.boolean(), default_rate_bps: z.number().int().min(0).max(4000), reviewed_by_owner: z.boolean() }),
  inventory: z.object({
    reservation_minutes: z.number().int().min(5).max(24 * 60),
    review_hold_hours: z.number().int().min(1).max(24 * 14),
    max_qty_per_line: z.number().int().min(1).max(20),
  }),
  loyalty: z.object({
    enabled: z.boolean(), points_per_100_rupees: z.number().int().min(0).max(1000), point_value_paise: z.number().int().min(1).max(10000),
    earn_milestone: z.enum(["shipped", "delivered"]), max_redeem_percent: z.number().int().min(0).max(100), min_redeem_points: z.number().int().min(0),
  }),
  referral: z.object({
    enabled: z.boolean(), referrer_points: z.number().int().min(0), referee_points: z.number().int().min(0), min_order_paise: z.number().int().min(0),
  }),
  samples: z.object({ enabled: z.boolean(), max_per_order: z.number().int().min(0).max(10), credit_valid_days: z.number().int().min(1).max(365), default_credit_paise: z.number().int().min(0).max(10_000_000) }),
  retention: z.object({
    abandoned_checkout_enabled: z.boolean(), abandoned_delay_minutes: z.number().int().min(15), abandoned_max_reminders: z.number().int().min(0).max(3),
    min_gap_hours: z.number().int().min(24), replenishment_enabled: z.boolean(), birthday_enabled: z.boolean(),
  }),
  notifications: z.object({ provider: z.enum(["none"]), from_email: z.string().max(120) }),
  analytics: z.object({ enabled: z.boolean() }),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTING_SCHEMAS)[K]> };

/** Payment destination lives under its own key and its own owner-only, re-authenticated code path. */
export const PaymentSettingsSchema = z.object({
  mode: z.enum(["manual_upi"]),
  payee_vpa: z.string().max(100),
  payee_name: z.string().max(60),
  merchant_category_code: z.string().regex(/^\d{4}$/).or(z.literal("")),
  attempt_expiry_minutes: z.number().int().min(10).max(24 * 60),
  require_customer_reference: z.boolean(),
});
export type PaymentSettings = z.infer<typeof PaymentSettingsSchema>;

export const DEFAULTS: Settings = {
  brand: {
    name: "Rosewayn", is_temporary: true, tagline: "Beauty, considered.", logo_media_id: null,
    colors: { ivory: "#FBF6F1", blush: "#F3DAD6", rose: "#A94F5E", plum: "#3B1A34", gold: "#9C7A3C" },
  },
  announcement: { enabled: true, text: "Temporary announcement — edit this in Admin → Homepage.", href: "/shop" },
  hero: {
    headline: "Beauty that feels like you", subhead: "Makeup and skincare essentials, chosen with care.",
    video_media_id: null, poster_media_id: null, cta_primary_label: "Shop Beauty", cta_secondary_label: "Find My Routine",
  },
  contact: { email: "", phone: "", address: "", hours: "" },
  business: { legal_name: "", gstin: "", grievance_officer: "", licence_notes: "" },
  tax: { enabled: false, inclusive: true, default_rate_bps: 0, reviewed_by_owner: false },
  inventory: { reservation_minutes: 30, review_hold_hours: 48, max_qty_per_line: 10 },
  loyalty: { enabled: false, points_per_100_rupees: 5, point_value_paise: 50, earn_milestone: "delivered", max_redeem_percent: 20, min_redeem_points: 100 },
  referral: { enabled: false, referrer_points: 200, referee_points: 100, min_order_paise: 49900 },
  samples: { enabled: false, max_per_order: 2, credit_valid_days: 60, default_credit_paise: 0 },
  retention: {
    abandoned_checkout_enabled: false, abandoned_delay_minutes: 60, abandoned_max_reminders: 1, min_gap_hours: 72,
    replenishment_enabled: false, birthday_enabled: false,
  },
  notifications: { provider: "none", from_email: "" },
  analytics: { enabled: true },
};

export const PAYMENT_DEFAULTS: PaymentSettings = {
  mode: "manual_upi", payee_vpa: "", payee_name: "", merchant_category_code: "", attempt_expiry_minutes: 30, require_customer_reference: false,
};

export async function getSetting<K extends SettingKey>(key: K, d: Db = db): Promise<Settings[K]> {
  const r = await d.query<{ value: any }>("SELECT value FROM settings WHERE key = $1", [key]);
  const merged = { ...(DEFAULTS[key] as object), ...(r.rows[0]?.value ?? {}) };
  return merged as Settings[K];
}

export async function getAllSettings(d: Db = db): Promise<Settings> {
  const r = await d.query<{ key: string; value: any }>("SELECT key, value FROM settings");
  const out: any = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = { ...(DEFAULTS as any)[k] };
  for (const row of r.rows) if (row.key in DEFAULTS) out[row.key] = { ...out[row.key], ...row.value };
  return out as Settings;
}

export async function getPaymentSettings(d: Db = db): Promise<PaymentSettings> {
  const r = await d.query<{ value: any }>("SELECT value FROM settings WHERE key = 'payment'");
  return { ...PAYMENT_DEFAULTS, ...(r.rows[0]?.value ?? {}) };
}

/** Public-safe projection: never includes the payee account. */
export async function getPublicSettings(d: Db = db) {
  const s = await getAllSettings(d);
  return { brand: s.brand, announcement: s.announcement, hero: s.hero, contact: s.contact, tax: { enabled: s.tax.enabled, inclusive: s.tax.inclusive }, loyalty: s.loyalty, referral: { enabled: s.referral.enabled }, samples: s.samples };
}

export async function updateSetting(d: Db, actor: Actor, key: string, value: unknown) {
  if (!(key in SETTING_SCHEMAS)) throw badRequest(`Unknown setting "${key}". Payment destination has its own protected endpoint.`);
  const k = key as SettingKey;
  const current = await getSetting(k, d);
  const parsed = SETTING_SCHEMAS[k].parse({ ...(current as object), ...(value as object) });
  await d.query(
    `INSERT INTO settings(key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [k, JSON.stringify(parsed), actor.id],
  );
  await audit(d, actor, `settings.${k}.update`, { type: "setting", id: k }, { before: current, after: parsed });
  return parsed;
}
