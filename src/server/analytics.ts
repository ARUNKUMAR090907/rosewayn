import { db, type Db } from "@/lib/db";
import { getSetting } from "./settings";

/** First-party, privacy-conscious analytics: no cookies, no IPs, no user ids, no free text. Only allowlisted ids and counts. */
export const EVENT_NAMES = ["product_view", "add_to_cart", "begin_checkout", "purchase_verified", "repeat_order", "search", "routine_finder_completed"] as const;
export type EventName = (typeof EVENT_NAMES)[number];
const ALLOWED_PROPS = new Set(["product_id", "variant_id", "qty", "value_paise", "order_total_paise", "item_count", "results", "has_results", "category", "source"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sanitizeProps(props: Record<string, unknown> = {}): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(props)) {
    if (!ALLOWED_PROPS.has(k)) continue;
    if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.trunc(v);
    else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") {
      if (k.endsWith("_id") ? UUID.test(v) : /^[a-z0-9_-]{1,40}$/i.test(v)) out[k] = v; // ids / short slugs only; never free text or emails
    }
  }
  return out;
}

export async function emitEvent(d: Db = db, name: string, props: Record<string, unknown> = {}) {
  if (!(EVENT_NAMES as readonly string[]).includes(name)) return false;
  if (!(await getSetting("analytics", d)).enabled) return false;
  await d.query("INSERT INTO analytics_events(name, props) VALUES ($1,$2)", [name, JSON.stringify(sanitizeProps(props))]);
  return true;
}
