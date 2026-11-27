"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, fieldErrors, get, inr, post } from "./api";
import { Summary } from "./Summary";

const STATES = ["Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal"];
type Addr = { id?: string; full_name: string; phone: string; line1: string; line2?: string | null; landmark?: string | null; city: string; state: string; pincode: string };
const EMPTY: Addr = { full_name: "", phone: "", line1: "", line2: "", landmark: "", city: "", state: "", pincode: "" };

export default function CheckoutClient({ email: initialEmail, saved, points, referral }: { email: string; saved: Addr[]; points: number; referral: string | null }) {
  const [cart, setCart] = useState<any>(null); const [cfg, setCfg] = useState<any>(null);
  const [email, setEmail] = useState(initialEmail);
  const [a, setA] = useState<Addr>(saved[0] ? { ...saved[0] } : EMPTY);
  const [coupon, setCoupon] = useState(""); const [redeem, setRedeem] = useState(0);
  const [mk, setMk] = useState(false), [ab, setAb] = useState(false), [save, setSave] = useState(false);
  const [quote, setQuote] = useState<any>(null);
  const [errs, setErrs] = useState<Record<string, string>>({}); const [formErr, setFormErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const key = useRef<string>("");

  // One idempotency key per checkout attempt, kept across reloads, so an interrupted/retried submit never creates a second order.
  useEffect(() => {
    try { key.current = sessionStorage.getItem("mb_checkout_key") || ""; if (!key.current) { key.current = crypto.randomUUID() + "-" + Date.now(); sessionStorage.setItem("mb_checkout_key", key.current); } }
    catch { key.current = crypto.randomUUID() + "-" + Date.now(); }
    try { const d = JSON.parse(localStorage.getItem("mb_checkout_draft") || "null"); if (d && !saved[0]) { setEmail((e) => e || d.email || ""); setA((x) => ({ ...x, ...(d.a || {}) })); } } catch {}
  }, [saved]);
  useEffect(() => { try { localStorage.setItem("mb_checkout_draft", JSON.stringify({ email, a })); } catch {} }, [email, a]); // address only; no payment data ever stored
  useEffect(() => { Promise.all([get("/cart"), get("/checkout/config")]).then(([c, f]) => { setCart(c); setCfg(f); }).catch((e) => setFormErr(e.message)); }, []);

  const pin = /^[1-9]\d{5}$/.test(a.pincode) ? a.pincode : null;
  const refreshQuote = useCallback(async () => {
    try { const q = await post("/cart/quote", { pincode: pin, email: email || null, redeemPoints: redeem || undefined }); setQuote(q.quote); } catch {}
  }, [pin, email, redeem]);
  useEffect(() => { if (cart?.items?.length) refreshQuote(); }, [cart, refreshQuote]);
  const set = (k: keyof Addr) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setA({ ...a, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErrs({}); setFormErr(null);
    try {
      const lines = cart.items.filter((i: any) => !i.unavailable).map((i: any) => ({ variantId: i.variantId, qty: i.qty, bundleId: i.bundleId ?? null }));
      const { id: _id, ...addr } = a as any;
      const r = await post("/checkout", { email, address: { ...addr, line2: addr.line2 || null, landmark: addr.landmark || null }, checkoutKey: key.current, lines, couponCode: cart.coupon || null, redeemPoints: redeem || undefined, referralCode: referral, consentMarketing: mk, consentAbandoned: ab, saveAddress: save });
      try { sessionStorage.removeItem("mb_checkout_key"); localStorage.setItem("mb_last_order", JSON.stringify({ number: r.number, token: r.accessToken })); } catch {}
      window.dispatchEvent(new Event("cart:changed"));
      window.location.href = `/order/${r.number}?t=${encodeURIComponent(r.accessToken)}`;
    } catch (err) {
      const fe = fieldErrors(err);
      const map: Record<string, string> = {}; for (const [k, v] of Object.entries(fe)) map[k.replace(/^address\./, "")] = v;
      setErrs(map);
      setFormErr(err instanceof ApiError ? (Object.keys(fe).length ? "Please fix the highlighted fields." : err.message) : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  const empty = cart && !cart.items.length;
  const issues = useMemo(() => (quote?.issues ?? []) as any[], [quote]);
  if (!cart && !formErr) return <div className="wrap section"><div className="spinner" role="status"><span className="sr-only">Loading checkout</span></div></div>;
  if (empty) return <div className="wrap section empty"><h1>Your bag is empty</h1><Link href="/shop" className="btn">Shop beauty</Link></div>;
  const E = ({ k }: { k: string }) => errs[k] ? <div className="err" role="alert">{errs[k]}</div> : null;
  return (
    <form className="wrap section" onSubmit={submit} noValidate>
      <h1>Checkout</h1>
      {cfg && !cfg.paymentsConfigured && <div className="notice warn" role="alert">Online payment isn’t set up yet, so orders can’t be placed right now. Please check back soon or contact the store.</div>}
      {formErr && <div className="notice error" role="alert">{formErr}</div>}
      {issues.map((i) => <div key={i.variantId + i.code} className="notice warn" role="alert">{i.message} <Link href="/cart">Review bag</Link></div>)}
      <div className="twocol">
        <div>
          <section className="card stack" aria-labelledby="c1">
            <h2 id="c1" style={{ fontSize: "1.3rem" }}>Contact</h2>
            <div className="field"><label htmlFor="email">Email</label><input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!errs.email} /><div className="hint">Order updates and your tracking link go here.</div><E k="email" /></div>
            {!initialEmail && <p className="small muted">Checking out as a guest. <Link href="/login?next=/checkout">Sign in</Link> to use saved addresses and points.</p>}
          </section>
          <section className="card stack" style={{ marginTop: 16 }} aria-labelledby="c2">
            <h2 id="c2" style={{ fontSize: "1.3rem" }}>Delivery address</h2>
            {saved.length > 0 && <div className="field"><label htmlFor="sv">Saved addresses</label><select id="sv" onChange={(e) => { const s = saved.find((x) => x.id === e.target.value); setA(s ? { ...s } : EMPTY); }}>{saved.map((s) => <option key={s.id} value={s.id}>{s.full_name}, {s.line1}, {s.pincode}</option>)}<option value="">Use a new address</option></select></div>}
            <div className="grid g2">
              <div className="field"><label htmlFor="fn">Full name</label><input id="fn" autoComplete="name" value={a.full_name} onChange={set("full_name")} aria-invalid={!!errs.full_name} /><E k="full_name" /></div>
              <div className="field"><label htmlFor="ph">Mobile number</label><input id="ph" inputMode="tel" autoComplete="tel" placeholder="10-digit mobile" value={a.phone} onChange={set("phone")} aria-invalid={!!errs.phone} /><E k="phone" /></div>
            </div>
            <div className="field"><label htmlFor="l1">Address line 1</label><input id="l1" autoComplete="address-line1" value={a.line1} onChange={set("line1")} /><E k="line1" /></div>
            <div className="field"><label htmlFor="l2">Address line 2 <span className="muted">(optional)</span></label><input id="l2" autoComplete="address-line2" value={a.line2 ?? ""} onChange={set("line2")} /></div>
            <div className="field"><label htmlFor="lm">Landmark <span className="muted">(optional)</span></label><input id="lm" value={a.landmark ?? ""} onChange={set("landmark")} /></div>
            <div className="grid g2">
              <div className="field"><label htmlFor="pc">PIN code</label><input id="pc" inputMode="numeric" maxLength={6} autoComplete="postal-code" value={a.pincode} onChange={set("pincode")} aria-invalid={!!errs.pincode} /><E k="pincode" /></div>
              <div className="field"><label htmlFor="ct">City</label><input id="ct" autoComplete="address-level2" value={a.city} onChange={set("city")} /><E k="city" /></div>
            </div>
            <div className="field"><label htmlFor="st">State</label><select id="st" autoComplete="address-level1" value={a.state} onChange={set("state")} aria-invalid={!!errs.state}><option value="">Select state</option>{STATES.map((s) => <option key={s}>{s}</option>)}</select><E k="state" /></div>
            {initialEmail && <label className="check"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save this address to my account</label>}
          </section>
          {points >= 1 && (
            <section className="card" style={{ marginTop: 16 }}><h2 style={{ fontSize: "1.3rem" }}>Points</h2>
              <p className="small">You have {points} points. <label htmlFor="rp" className="small">Use</label> <input id="rp" type="number" min={0} max={points} value={redeem || ""} onChange={(e) => setRedeem(Math.max(0, Math.min(points, Number(e.target.value) || 0)))} style={{ width: 110, display: "inline-block" }} /> points</p>
              {quote?.loyalty?.clamped && <p className="small muted">Applied {quote.loyalty.applied} points (the maximum allowed on this order).</p>}</section>)}
          <section className="card stack" style={{ marginTop: 16 }} aria-labelledby="c3">
            <h2 id="c3" style={{ fontSize: "1.3rem" }}>Updates &amp; offers <span className="muted" style={{ fontSize: ".9rem" }}>(optional)</span></h2>
            <p className="small muted">Order confirmations always reach you. These boxes are unticked by default; tick only if you’d like more.</p>
            <label className="check"><input type="checkbox" checked={mk} onChange={(e) => setMk(e.target.checked)} /> Send me occasional offers and new arrivals by email.</label>
            <label className="check"><input type="checkbox" checked={ab} onChange={(e) => setAb(e.target.checked)} /> Remind me if I leave something in my bag (at most a few times).</label>
          </section>
        </div>
        <aside className="card sticky-sum" aria-label="Order summary">
          <h2 style={{ fontSize: "1.3rem" }}>Order summary</h2>
          <ul className="small" style={{ listStyle: "none", padding: 0 }}>{cart?.items.map((i: any) => <li key={i.variantId + (i.bundleId ?? "")} className="row between" style={{ padding: "4px 0" }}><span>{i.productName} — {i.variantName} × {i.qty}</span><span>{i.unavailable ? "—" : inr(i.total)}</span></li>)}</ul>
          <Summary q={quote ?? cart?.quote} />
          <div className="notice info small"><strong>How payment works:</strong> after you place the order you’ll pay by UPI to our account, then tell us the transaction reference. We confirm your order once we’ve seen the payment in our bank account. We never ask for your UPI PIN, password or OTP.</div>
          <button className="btn" style={{ width: "100%" }} disabled={busy || (cfg && !cfg.paymentsConfigured) || issues.length > 0}>{busy ? "Placing order…" : "Place order & pay by UPI"}</button>
          <p className="small muted" style={{ marginTop: 8 }}>By placing the order you agree to our <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy Policy</Link>.</p>
        </aside>
      </div>
    </form>
  );
}
