"use client";
import { useState } from "react";
import { post } from "./api";
export default function SampleAdd({ variantId }: { variantId: string }) {
  const [s, setS] = useState<string>("");
  return <><button className="btn sm" onClick={async () => { try { await post("/cart/items", { variantId, qty: 1 }); window.dispatchEvent(new Event("cart:changed")); setS("Added"); } catch (e: any) { setS(e.message); } }}>Add sample</button> <span className="small" role="status">{s}</span></>;
}
