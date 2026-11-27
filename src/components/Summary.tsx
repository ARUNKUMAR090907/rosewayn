"use client";
import { inr } from "./api";

export function Summary({ q, showShipping = true }: { q: any; showShipping?: boolean }) {
  if (!q) return null;
  const t = q.totals; const row = (l: string, v: string, cls = "") => <div className={"row between " + cls} style={{ padding: "4px 0" }}><span>{l}</span><span>{v}</span></div>;
  return (
    <div aria-live="polite">
      {row("Subtotal", inr(t.subtotal))}
      {t.promoDiscount > 0 && row("Offers", "−" + inr(t.promoDiscount))}
      {t.bundleDiscount > 0 && row("Bundle savings", "−" + inr(t.bundleDiscount))}
      {t.couponDiscount > 0 && row(`Coupon ${q.coupon?.code ?? ""}`, "−" + inr(t.couponDiscount))}
      {t.sampleCredit > 0 && row("Sample credit", "−" + inr(t.sampleCredit))}
      {t.loyaltyDiscount > 0 && row("Points", "−" + inr(t.loyaltyDiscount))}
      {showShipping && row("Shipping", t.shipping == null ? "Enter PIN code" : t.shipping === 0 ? "Free" : inr(t.shipping))}
      {t.tax > 0 && !t.taxInclusive && row("Tax", inr(t.tax))}
      <hr style={{ border: 0, borderTop: "1px solid var(--line)" }} />
      {row("Total", t.total == null ? "—" : inr(t.total), "")}
      {t.tax > 0 && t.taxInclusive && <div className="small muted">Includes {inr(t.tax)} in taxes</div>}
      {q.shipping?.amountToFree > 0 && !q.shipping.free && <p className="small" style={{ color: "var(--rose)" }}>Add {inr(q.shipping.amountToFree)} more for free shipping.</p>}
      {q.shipping?.estDaysMin != null && <p className="small muted">Estimated delivery {q.shipping.estDaysMin}–{q.shipping.estDaysMax} working days after dispatch.</p>}
    </div>
  );
}
