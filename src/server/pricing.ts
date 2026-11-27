import { db, type Db } from "@/lib/db";
import { AppError, badRequest, unprocessable } from "@/lib/errors";
import { allocate, divRound } from "@/lib/money";
import { getAllSettings } from "./settings";
import { isPurchasable } from "./catalog";
import { loyaltyBalance } from "./loyalty";

export type QuoteLineInput = { variantId: string; qty: number; bundleId?: string | null };
export type QuoteInput = {
  lines: QuoteLineInput[];
  couponCode?: string | null;
  pincode?: string | null;
  userId?: string | null;
  email?: string | null;
  redeemPoints?: number;
  useSampleCredits?: boolean;
  /** Skip the "enough stock right now" check (order creation enforces it under row locks instead). */
  skipAvailability?: boolean;
};

export type QuoteLine = {
  variantId: string; productId: string; bundleId: string | null; qty: number;
  productName: string; variantName: string; sku: string; shadeName: string | null; hsnCode: string | null; imageId: string | null;
  unitPrice: number; subtotal: number;
  promoDiscount: number; bundleDiscount: number; couponDiscount: number; sampleCredit: number; loyaltyDiscount: number; discount: number;
  net: number; taxRateBps: number; tax: number; total: number; isSample: boolean;
  detail: { promotion?: { id: string; name: string }; bundle?: { id: string; name: string }; coupon?: string; sampleCreditIds?: string[] };
};

export type Quote = {
  lines: QuoteLine[];
  totals: {
    subtotal: number; promoDiscount: number; bundleDiscount: number; couponDiscount: number; loyaltyDiscount: number; sampleCredit: number;
    discount: number; shipping: number | null; tax: number; taxInclusive: boolean; total: number | null;
  };
  shipping: { zoneId: string | null; zoneName: string | null; serviceable: boolean | null; estDaysMin: number | null; estDaysMax: number | null; freeThreshold: number | null; amountToFree: number | null; free: boolean };
  coupon: { code: string; ok: boolean; reason?: string; freeShipping?: boolean } | null;
  loyalty: { enabled: boolean; balance: number; requested: number; applied: number; valuePaise: number; clamped: boolean };
  bundles: { bundleId: string; name: string; met: boolean; units: number; minItems: number; maxItems: number | null; message?: string }[];
  issues: { variantId: string; code: "unavailable" | "insufficient_stock" | "qty_limit" | "inactive"; message: string; available?: number }[];
  redeemedPoints: number;
  sampleCreditIds: string[];
};

const PIN_RE = /^[1-9][0-9]{5}$/;
export const isValidPincode = (p: string) => PIN_RE.test(p);

export async function findShippingZone(d: Db, pincode: string) {
  const zones = (await d.query("SELECT * FROM shipping_zones WHERE is_active")).rows;
  let best: any = null, bestLen = -1;
  for (const z of zones) {
    for (const pre of z.pincode_prefixes as string[]) if (pincode.startsWith(pre) && pre.length > bestLen) { best = z; bestLen = pre.length; }
  }
  return best ?? zones.find((z: any) => z.is_default) ?? null;
}

const inWindow = (r: { starts_at: Date | null; ends_at: Date | null }, now: Date) => (!r.starts_at || new Date(r.starts_at) <= now) && (!r.ends_at || new Date(r.ends_at) > now);

async function currentMonthIST(): Promise<number> {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", month: "numeric" }).format(new Date()));
}

export async function priceCart(d: Db, input: QuoteInput, now = new Date()): Promise<Quote> {
  const settings = await getAllSettings(d);
  const issues: Quote["issues"] = [];
  if (!input.lines.length) throw badRequest("Your cart is empty.", undefined, "empty_cart");
  for (const l of input.lines) {
    if (!Number.isInteger(l.qty) || l.qty < 1) throw badRequest("Quantities must be whole numbers of at least 1.");
  }

  // Merge duplicate (variant, bundle) lines.
  const keyOf = (l: QuoteLineInput) => `${l.variantId}|${l.bundleId ?? ""}`;
  const merged = new Map<string, QuoteLineInput>();
  for (const l of input.lines) {
    const k = keyOf(l);
    const ex = merged.get(k);
    merged.set(k, ex ? { ...ex, qty: ex.qty + l.qty } : { ...l, bundleId: l.bundleId ?? null });
  }
  const lineInputs = [...merged.values()];

  const vr = await d.query(
    `SELECT v.*, p.name AS product_name, p.status AS product_status, p.manual_unavailable AS product_manual_unavailable, p.category_id, p.hsn_code, p.gst_rate_bps, p.is_sample,
            (SELECT pm.media_id FROM product_media pm JOIN media m ON m.id = pm.media_id AND m.deleted_at IS NULL AND m.kind = 'image'
              WHERE pm.product_id = p.id AND (pm.variant_id = v.id OR pm.variant_id IS NULL) ORDER BY (pm.variant_id IS NULL), pm.position LIMIT 1) AS image_id
       FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1::uuid[])`,
    [lineInputs.map((l) => l.variantId)],
  );
  const vmap = new Map(vr.rows.map((v: any) => [v.id, v]));

  // Total qty per variant (across bundle/non-bundle lines) for the stock check.
  const perVariant = new Map<string, number>();
  for (const l of lineInputs) perVariant.set(l.variantId, (perVariant.get(l.variantId) ?? 0) + l.qty);

  const lines: QuoteLine[] = [];
  for (const li of lineInputs) {
    const v: any = vmap.get(li.variantId);
    if (!v) { issues.push({ variantId: li.variantId, code: "unavailable", message: "This item is no longer sold." }); continue; }
    if (!isPurchasable({ status: v.product_status, manual_unavailable: v.product_manual_unavailable }, v)) {
      const soldOut = v.product_status === "active" && v.is_active && !v.manual_unavailable && !v.product_manual_unavailable;
      issues.push({ variantId: v.id, code: "unavailable", message: soldOut ? `${v.product_name} — ${v.name} is sold out.` : `${v.product_name} — ${v.name} is currently unavailable.` });
      continue;
    }
    if (li.qty > settings.inventory.max_qty_per_line) {
      issues.push({ variantId: v.id, code: "qty_limit", message: `You can buy up to ${settings.inventory.max_qty_per_line} of ${v.product_name} at a time.` });
    }
    const want = perVariant.get(v.id) ?? li.qty;
    const available = Math.max(v.on_hand - v.reserved, 0);
    if (!input.skipAvailability && want > available) {
      issues.push({ variantId: v.id, code: "insufficient_stock", message: `Only ${available} of ${v.product_name} — ${v.name} left.`, available });
    }
    lines.push({
      variantId: v.id, productId: v.product_id, bundleId: li.bundleId ?? null, qty: li.qty,
      productName: v.product_name, variantName: v.name, sku: v.sku, shadeName: v.shade_name, hsnCode: v.hsn_code, imageId: v.image_id,
      unitPrice: v.price_paise, subtotal: v.price_paise * li.qty,
      promoDiscount: 0, bundleDiscount: 0, couponDiscount: 0, sampleCredit: 0, loyaltyDiscount: 0, discount: 0, net: 0,
      taxRateBps: 0, tax: 0, total: 0, isSample: !!v.is_sample, detail: {},
    });
    (lines[lines.length - 1] as any)._cat = v.category_id;
  }
  const catOf = (l: QuoteLine) => (l as any)._cat as string | null;

  // Samples: limited per order and only when the programme is on.
  const sampleUnits = lines.filter((l) => l.isSample).reduce((a, l) => a + l.qty, 0);
  if (sampleUnits > 0) {
    if (!settings.samples.enabled) throw unprocessable("Samples are not available right now.", "samples_disabled");
    if (sampleUnits > settings.samples.max_per_order) throw unprocessable(`You can add up to ${settings.samples.max_per_order} samples per order.`, "samples_limit");
  }

  // 1) Automatic promotions (best single promotion per line; bundle lines and samples excluded).
  const promos = (await d.query("SELECT * FROM promotions WHERE is_active")).rows.filter((p: any) => inWindow(p, now));
  for (const l of lines) {
    if (l.bundleId || l.isSample) continue;
    let best = 0, bestP: any = null;
    for (const p of promos) {
      const prodOk = !p.eligible_product_ids.length || p.eligible_product_ids.includes(l.productId);
      const catOk = !p.eligible_category_ids.length || (catOf(l) && p.eligible_category_ids.includes(catOf(l)));
      const scoped = p.eligible_product_ids.length || p.eligible_category_ids.length;
      const ok = scoped ? (p.eligible_product_ids.length && prodOk) || (p.eligible_category_ids.length && catOk) : true;
      if (!ok) continue;
      const amt = p.kind === "percent_off" ? divRound(l.subtotal * p.value, 10000) : Math.min(p.value * l.qty, l.subtotal);
      if (amt > best) { best = Math.min(amt, l.subtotal); bestP = p; }
    }
    if (best > 0) { l.promoDiscount = best; l.detail.promotion = { id: bestP.id, name: bestP.name }; }
  }

  // 2) Bundles / kits.
  const bundleIds = [...new Set(lines.filter((l) => l.bundleId).map((l) => l.bundleId as string))];
  const bundlesInfo: Quote["bundles"] = [];
  if (bundleIds.length) {
    const bundles = (await d.query("SELECT * FROM bundles WHERE id = ANY($1::uuid[])", [bundleIds])).rows;
    const bps = (await d.query("SELECT * FROM bundle_products WHERE bundle_id = ANY($1::uuid[])", [bundleIds])).rows;
    for (const b of bundles) {
      const bl = lines.filter((l) => l.bundleId === b.id);
      const units = bl.reduce((a, l) => a + l.qty, 0);
      const active = b.is_active && inWindow(b, now);
      const elig = bps.filter((x: any) => x.bundle_id === b.id);
      const info: Quote["bundles"][number] = { bundleId: b.id, name: b.name, met: false, units, minItems: b.min_items, maxItems: b.max_items, };
      if (!active) { info.message = "This bundle is not currently available."; bundlesInfo.push(info); continue; }
      let discount = 0;
      if (b.kind === "build_kit") {
        const allowed = bl.every((l) => elig.some((x: any) => x.product_id === l.productId));
        if (!allowed) info.message = "Some items are not eligible for this kit.";
        else if (b.max_items && units > b.max_items) info.message = `This kit allows up to ${b.max_items} items.`;
        else if (units < b.min_items) info.message = `Add ${b.min_items - units} more item${b.min_items - units === 1 ? "" : "s"} to unlock the kit price.`;
        else {
          info.met = true;
          const base = bl.reduce((a, l) => a + l.subtotal, 0);
          discount = b.discount_kind === "percent" ? divRound(base * b.discount_value, 10000) : Math.min(b.discount_value, base);
        }
      } else {
        // fixed_set: need N complete sets of the required product(+variant) quantities.
        let sets = Infinity;
        for (const x of elig) {
          const have = bl.filter((l) => l.productId === x.product_id && (!x.variant_id || l.variantId === x.variant_id)).reduce((a, l) => a + l.qty, 0);
          sets = Math.min(sets, Math.floor(have / x.qty));
        }
        if (!elig.length || sets < 1 || !isFinite(sets)) info.message = "Add every item in the set to get the bundle price.";
        else {
          info.met = true;
          const base = bl.reduce((a, l) => a + l.subtotal, 0);
          discount = b.discount_kind === "percent" ? divRound(base * b.discount_value, 10000) : Math.min(b.discount_value * sets, base);
        }
      }
      if (discount > 0) {
        const parts = allocate(discount, bl.map((l) => l.subtotal));
        bl.forEach((l, i) => { l.bundleDiscount = parts[i]; l.detail.bundle = { id: b.id, name: b.name }; });
      }
      bundlesInfo.push(info);
    }
  }

  const netAfterAuto = (l: QuoteLine) => l.subtotal - l.promoDiscount - l.bundleDiscount;

  // 3) Coupon.
  let coupon: Quote["coupon"] = null;
  let freeShippingByCoupon = false;
  if (input.couponCode?.trim()) {
    const code = input.couponCode.trim();
    const c = (await d.query("SELECT * FROM coupons WHERE upper(code) = upper($1)", [code])).rows[0];
    const fail = (reason: string) => { coupon = { code, ok: false, reason }; };
    if (!c || !c.is_active) fail("This code isn't valid.");
    else if (!inWindow(c, now)) fail("This code isn't active right now.");
    else if (c.usage_limit != null && c.used_count >= c.usage_limit) fail("This code has been fully redeemed.");
    else {
      const emailLower = input.email?.trim().toLowerCase() || null;
      const eligLines = lines.filter((l) => {
        if (l.isSample) return false;
        if (c.excluded_product_ids.includes(l.productId)) return false;
        if (!c.stackable_with_promotions && (l.promoDiscount > 0 || l.bundleDiscount > 0)) return false;
        const scoped = c.eligible_product_ids.length || c.eligible_category_ids.length;
        if (!scoped) return true;
        return c.eligible_product_ids.includes(l.productId) || (catOf(l) && c.eligible_category_ids.includes(catOf(l)));
      });
      const eligNet = eligLines.reduce((a, l) => a + netAfterAuto(l), 0);
      let reason: string | null = null;
      if (c.kind !== "free_shipping" && eligLines.length === 0) reason = "This code doesn't apply to the items in your cart.";
      else if (eligNet < c.min_subtotal_paise) reason = `Spend at least ₹${(c.min_subtotal_paise / 100).toFixed(0)} on eligible items to use this code.`;
      if (!reason && c.requires_birthday_month) {
        if (!input.userId) reason = "Sign in to use a birthday-month offer.";
        else {
          const u = (await d.query("SELECT birth_month FROM users WHERE id = $1", [input.userId])).rows[0];
          if (!u?.birth_month || u.birth_month !== (await currentMonthIST())) reason = "This offer is for customers in their birthday month.";
        }
      }
      if (!reason && c.first_order_only) {
        const prior = (await d.query(
          `SELECT 1 FROM orders WHERE status IN ('confirmed','completed') AND (($1::uuid IS NOT NULL AND user_id = $1) OR ($2::text IS NOT NULL AND lower(email) = $2)) LIMIT 1`,
          [input.userId ?? null, emailLower],
        )).rows.length;
        if (prior) reason = "This code is for first orders only.";
      }
      if (!reason && c.per_customer_limit != null && (input.userId || emailLower)) {
        const used = (await d.query(
          `SELECT count(*)::int AS n FROM coupon_redemptions WHERE coupon_id = $1 AND reversed_at IS NULL AND (($2::uuid IS NOT NULL AND user_id = $2) OR ($3::text IS NOT NULL AND email_lower = $3))`,
          [c.id, input.userId ?? null, emailLower],
        )).rows[0].n;
        if (used >= c.per_customer_limit) reason = "You've already used this code the maximum number of times.";
      }
      if (reason) fail(reason);
      else if (c.kind === "free_shipping") { coupon = { code: c.code, ok: true, freeShipping: true }; freeShippingByCoupon = true; }
      else {
        let amount = c.kind === "percent" ? divRound(eligNet * c.value, 10000) : Math.min(c.value, eligNet);
        if (c.max_discount_paise != null) amount = Math.min(amount, c.max_discount_paise);
        amount = Math.min(amount, eligNet);
        const parts = allocate(amount, eligLines.map(netAfterAuto));
        eligLines.forEach((l, i) => { l.couponDiscount = parts[i]; if (parts[i] > 0) l.detail.coupon = c.code; });
        coupon = { code: c.code, ok: true };
      }
    }
  }

  // 4) Sample-to-full-size credits.
  const sampleCreditIds: string[] = [];
  if (input.useSampleCredits !== false && settings.samples.enabled && (input.userId || input.email)) {
    const credits = (await d.query(
      `SELECT * FROM sample_credits WHERE status = 'available' AND (expires_at IS NULL OR expires_at > $3)
         AND (($1::uuid IS NOT NULL AND user_id = $1) OR ($2::text IS NOT NULL AND email_lower = $2)) ORDER BY created_at`,
      [input.userId ?? null, input.email?.trim().toLowerCase() || null, now],
    )).rows;
    for (const cr of credits) {
      const l = lines.find((x) => x.productId === cr.full_size_product_id && !x.isSample && x.sampleCredit === 0);
      if (!l) continue;
      const room = netAfterAuto(l) - l.couponDiscount;
      const amt = Math.min(cr.credit_paise, Math.max(room, 0));
      if (amt > 0) { l.sampleCredit = amt; (l.detail.sampleCreditIds ??= []).push(cr.id); sampleCreditIds.push(cr.id); }
    }
  }

  // 5) Loyalty redemption (capped as a percent of the remaining merchandise value).
  const loyalty = { enabled: settings.loyalty.enabled, balance: 0, requested: Math.max(0, Math.floor(input.redeemPoints ?? 0)), applied: 0, valuePaise: 0, clamped: false };
  if (loyalty.enabled && input.userId) loyalty.balance = await loyaltyBalance(d, input.userId);
  if (loyalty.requested > 0) {
    if (!loyalty.enabled || !input.userId) throw unprocessable("Sign in to redeem loyalty points.", "loyalty_unavailable");
    const remaining = lines.reduce((a, l) => a + netAfterAuto(l) - l.couponDiscount - l.sampleCredit, 0);
    const capPaise = Math.floor((remaining * settings.loyalty.max_redeem_percent) / 100);
    const maxPts = Math.min(loyalty.balance, Math.floor(capPaise / settings.loyalty.point_value_paise));
    let pts = Math.min(loyalty.requested, maxPts);
    if (pts < settings.loyalty.min_redeem_points) pts = 0;
    loyalty.clamped = pts !== loyalty.requested;
    loyalty.applied = pts;
    loyalty.valuePaise = pts * settings.loyalty.point_value_paise;
    if (loyalty.valuePaise > 0) {
      const parts = allocate(loyalty.valuePaise, lines.map((l) => netAfterAuto(l) - l.couponDiscount - l.sampleCredit));
      lines.forEach((l, i) => (l.loyaltyDiscount = parts[i]));
    }
  }

  // 6) Per-line net + tax.
  const taxOn = settings.tax.enabled;
  for (const l of lines) {
    l.discount = l.promoDiscount + l.bundleDiscount + l.couponDiscount + l.sampleCredit + l.loyaltyDiscount;
    l.net = l.subtotal - l.discount;
    if (l.net < 0) throw new AppError("pricing_error", "Discounts exceed the item price.", 500);
    if (taxOn) {
      const rate = (vmap.get(l.variantId) as any).gst_rate_bps ?? settings.tax.default_rate_bps;
      l.taxRateBps = rate;
      l.tax = settings.tax.inclusive ? divRound(l.net * rate, 10000 + rate) : divRound(l.net * rate, 10000);
    }
    l.total = l.net + (taxOn && !settings.tax.inclusive ? l.tax : 0);
  }
  const sum = (f: (l: QuoteLine) => number) => lines.reduce((a, l) => a + f(l), 0);

  // 7) Shipping.
  const merchNet = sum((l) => l.net);
  const shipping: Quote["shipping"] = { zoneId: null, zoneName: null, serviceable: null, estDaysMin: null, estDaysMax: null, freeThreshold: null, amountToFree: null, free: false };
  let shippingPaise: number | null = null;
  if (input.pincode) {
    if (!isValidPincode(input.pincode)) throw badRequest("Enter a valid 6-digit PIN code.", undefined, "bad_pincode");
    const z = await findShippingZone(d, input.pincode);
    if (!z) { shipping.serviceable = false; }
    else {
      shipping.serviceable = true; shipping.zoneId = z.id; shipping.zoneName = z.name; shipping.estDaysMin = z.est_days_min; shipping.estDaysMax = z.est_days_max;
      shipping.freeThreshold = z.free_threshold_paise;
      const free = freeShippingByCoupon || (z.free_threshold_paise != null && merchNet >= z.free_threshold_paise);
      shipping.free = free;
      shipping.amountToFree = z.free_threshold_paise != null && !free ? z.free_threshold_paise - merchNet : null;
      shippingPaise = free ? 0 : z.flat_rate_paise;
    }
  }

  const totals = {
    subtotal: sum((l) => l.subtotal), promoDiscount: sum((l) => l.promoDiscount), bundleDiscount: sum((l) => l.bundleDiscount), couponDiscount: sum((l) => l.couponDiscount),
    loyaltyDiscount: sum((l) => l.loyaltyDiscount), sampleCredit: sum((l) => l.sampleCredit), discount: sum((l) => l.discount),
    shipping: shippingPaise, tax: sum((l) => l.tax), taxInclusive: !taxOn || settings.tax.inclusive, total: null as number | null,
  };
  if (shippingPaise != null) totals.total = totals.subtotal - totals.discount + shippingPaise + (totals.taxInclusive ? 0 : totals.tax);

  for (const l of lines) delete (l as any)._cat;
  return { lines, totals, shipping, coupon, loyalty, bundles: bundlesInfo, issues, redeemedPoints: loyalty.applied, sampleCreditIds };
}
