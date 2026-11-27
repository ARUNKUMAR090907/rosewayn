"use client";
import { useState } from "react";
import { post } from "./api";
export default function WishlistActions({ productId, variantId }: { productId: string; variantId: string | null }) {
  const [msg, setMsg] = useState<string | null>(null); const [gone, setGone] = useState(false);
  if (gone) return null;
  return <div className="row" style={{ marginTop: 8 }}>
    {variantId ? <button className="btn sm" onClick={async () => { try { await post("/cart/items", { variantId, qty: 1 }); window.dispatchEvent(new Event("cart:changed")); setMsg("Added to bag"); } catch (e: any) { setMsg(e.message); } }}>Move to bag</button> : <span className="small muted">Sold out</span>}
    <button className="linkbtn small" onClick={async () => { await post("/account/wishlist", { productId }); setGone(true); }}>Remove</button>{msg && <span className="small" role="status">{msg}</span>}</div>;
}
