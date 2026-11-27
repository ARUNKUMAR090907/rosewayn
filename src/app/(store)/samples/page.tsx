import type { Metadata } from "next";
import Link from "next/link";
import SampleAdd from "@/components/SampleAdd";
import { listSamples } from "@/server/engagement";
import { formatINR } from "@/lib/money";
export const metadata: Metadata = { title: "Try before you commit — samples" };
export default async function Samples() {
  const s: any = await listSamples();
  return <div className="wrap section" style={{ maxWidth: 900 }}><div className="eyebrow">Samples</div><h1>Try it first</h1>
    {!s.enabled || s.items.length === 0 ? <div className="empty card"><p className="muted">Samples aren’t available right now.</p><Link href="/shop" className="btn">Shop beauty</Link></div> : <>
      <p className="muted">Up to {s.maxPerOrder} samples per order. If you love one, you’ll get a credit toward the full size, valid for {s.creditValidDays} days after delivery.</p>
      <div className="grid g3">{s.items.map((i: any) => <div key={i.id} className="card"><h3>{i.name}</h3><p className="small muted">{formatINR(i.price_paise)}{i.credit_paise > 0 && i.full_size_name ? ` · ${formatINR(i.credit_paise)} credit toward ${i.full_size_name}` : ""}</p><SampleAdd variantId={i.variant_id} /></div>)}</div></>}</div>;
}
