"use client";
import { useEffect, useState } from "react";
export default function TrackClient() {
  const [num, setNum] = useState(""); const [key, setKey] = useState(""); const [last, setLast] = useState<{ number: string; token: string } | null>(null);
  useEffect(() => { try { const l = JSON.parse(localStorage.getItem("mb_last_order") || "null"); if (l?.number) setLast(l); } catch {} }, []);
  return (
    <div className="wrap section" style={{ maxWidth: 560 }}>
      <h1>Track an order</h1>
      {last && <div className="notice info"><strong>Your latest order on this device:</strong> <a href={`/order/${last.number}?t=${encodeURIComponent(last.token)}`}>{last.number}</a></div>}
      <form className="card" onSubmit={(e) => { e.preventDefault(); window.location.href = `/order/${num.trim().toUpperCase()}?t=${encodeURIComponent(key.trim())}`; }}>
        <p className="small muted">Use the private link in your order confirmation, or enter your order number and tracking key. Signed-in customers can see every order under <a href="/account">My account</a>.</p>
        <div className="field"><label htmlFor="on">Order number</label><input id="on" value={num} onChange={(e) => setNum(e.target.value)} placeholder="MB…" required /></div>
        <div className="field"><label htmlFor="tk">Tracking key</label><input id="tk" value={key} onChange={(e) => setKey(e.target.value)} required autoComplete="off" /></div>
        <button className="btn">Find my order</button>
      </form>
    </div>
  );
}
