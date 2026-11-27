/** All money is integer paise. No floating point anywhere in payable totals. */

export function formatINR(paise: number, opts: { compact?: boolean } = {}): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const p = abs % 100;
  // Indian digit grouping: 12,34,567
  const s = String(rupees);
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
  const out = "₹" + grouped + (p === 0 && opts.compact ? "" : "." + String(p).padStart(2, "0"));
  return neg ? "-" + out : out;
}

/** "499.00" — exact decimal string for UPI `am` parameter and displays; never goes through float math. */
export function paiseToDecimal(paise: number): string {
  if (!Number.isInteger(paise) || paise < 0) throw new Error("paise must be a non-negative integer");
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
}

/** Parse a rupee string like "1,299.5" into paise. Returns null if not a valid amount. */
export function rupeesToPaise(input: string | number): number | null {
  const s = String(input).trim().replace(/,/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return parseInt(m[1], 10) * 100 + (m[2] ? parseInt(m[2].padEnd(2, "0"), 10) : 0);
}

/**
 * Split `total` across `weights` proportionally using the largest-remainder method so the parts
 * always sum EXACTLY to total (needed so line-level discounts/taxes reconcile with order totals).
 */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const floors = raw.map(Math.floor);
  let remainder = total - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remainder > 0 && k < order.length; k++, remainder--) floors[order[k].i]++;
  return floors;
}

/** Round-half-up integer division for non-negative numbers. */
export function divRound(num: number, den: number): number {
  return Math.floor((num * 2 + den) / (den * 2));
}
