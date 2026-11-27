import type { Metadata } from "next";
import Link from "next/link";
import KitClient from "@/components/KitClient";
import { listKits } from "@/server/engagement";
export const metadata: Metadata = { title: "Build my beauty kit" };
export default async function Kit() {
  const kits = (await listKits()).filter((k: any) => k.options.length > 0);
  return <div className="wrap section" style={{ maxWidth: 960 }}><div className="eyebrow">Build my kit</div><h1>Pick your own set</h1>
    {kits.length === 0 ? <div className="empty card"><p className="muted">No kits are available right now.</p><Link className="btn" href="/shop">Shop beauty</Link></div> : <KitClient kits={kits} />}</div>;
}
