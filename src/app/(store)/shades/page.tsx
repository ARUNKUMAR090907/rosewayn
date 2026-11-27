import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/db";
import { formatINR } from "@/lib/money";
export const metadata: Metadata = { title: "Shade & finish explorer" };
type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const FAMILIES = ["fair", "light", "medium", "tan", "deep", "rich"]; const UNDERTONES = ["cool", "warm", "neutral", "olive"];

export default async function Shades({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams; const fam = one(sp.family), und = one(sp.undertone), fin = one(sp.finish);
  const finishes = (await db.query("SELECT DISTINCT v.finish AS f FROM variants v JOIN products p ON p.id = v.product_id WHERE p.status='active' AND v.is_active AND v.finish IS NOT NULL ORDER BY 1")).rows.map((r: any) => r.f as string);
  const rows = (await db.query(
    `SELECT v.id, v.shade_name, v.shade_hex, v.shade_family, v.undertone, v.finish, v.price_paise, p.name AS product, p.slug, (v.on_hand - v.reserved > 0 AND NOT v.manual_unavailable AND NOT p.manual_unavailable) AS in_stock
       FROM variants v JOIN products p ON p.id = v.product_id AND p.status = 'active' AND NOT p.is_sample
      WHERE v.is_active AND v.shade_hex IS NOT NULL AND ($1::text IS NULL OR v.shade_family = $1) AND ($2::text IS NULL OR v.undertone = $2) AND ($3::text IS NULL OR v.finish = $3)
      ORDER BY p.name, v.position LIMIT 300`, [fam ?? null, und ?? null, fin ?? null])).rows;
  const Pick = ({ name, label, opts, cur }: { name: string; label: string; opts: string[]; cur?: string }) => (
    <div className="field"><div style={{ fontWeight: 600, fontSize: ".875rem", marginBottom: 4 }}>{label}</div><div className="chips">
      <Link className={"chip" + (!cur ? " on" : "")} href={q({ [name]: undefined })}>All</Link>{opts.map((o) => <Link key={o} className={"chip" + (cur === o ? " on" : "")} href={q({ [name]: o })} aria-current={cur === o}>{o}</Link>)}</div></div>);
  const q = (over: Record<string, string | undefined>) => { const u = new URLSearchParams(); const base: Record<string, string | undefined> = { family: fam, undertone: und, finish: fin, ...over }; for (const [k, v] of Object.entries(base)) if (v) u.set(k, v); const s = u.toString(); return "/shades" + (s ? `?${s}` : ""); };
  return (
    <div className="wrap section"><div className="eyebrow">Shade &amp; finish explorer</div><h1>Find your shade</h1>
      <p className="muted" style={{ maxWidth: 640 }}>Browse every shade we carry. Swatches are on-screen approximations — screens vary, so use the shade name and undertone as your guide.</p>
      <Pick name="family" label="Depth" opts={FAMILIES} cur={fam} /><Pick name="undertone" label="Undertone" opts={UNDERTONES} cur={und} />{finishes.length > 0 && <Pick name="finish" label="Finish" opts={finishes} cur={fin} />}
      <p className="small muted" role="status">{rows.length} shade{rows.length === 1 ? "" : "s"}</p>
      {rows.length === 0 ? <div className="empty card"><p className="muted">No shades match those filters.</p><Link className="btn" href="/shades">Clear filters</Link></div> :
        <div className="grid g3">{rows.map((r: any) => <Link key={r.id} href={`/p/${r.slug}`} className="card row" style={{ textDecoration: "none", opacity: r.in_stock ? 1 : .6 }}><span className="swatch" style={{ background: r.shade_hex, flex: "none", width: 48, height: 48, cursor: "pointer" }} aria-hidden /><span><strong>{r.shade_name}</strong><br /><span className="small muted">{r.product} · {[r.shade_family, r.undertone, r.finish].filter(Boolean).join(" · ")}</span><br /><span className="small">{formatINR(r.price_paise)}{r.in_stock ? "" : " · sold out"}</span></span></Link>)}</div>}</div>);
}
