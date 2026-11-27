"use client";
import { useState } from "react";
import { post } from "./api";
export default function ReportReview({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "open" | "sent" | string>("idle"); const [reason, setReason] = useState("");
  if (state === "sent") return <span className="small muted">Thanks, we’ll take a look.</span>;
  if (state === "idle") return <button className="linkbtn small" onClick={() => setState("open")}>Report</button>;
  return <form className="row wrapflex" onSubmit={async (e) => { e.preventDefault(); try { await post(`/reviews/${id}/report`, { reason }); setState("sent"); } catch (err: any) { setState(err.message); } }}>
    <label className="sr-only" htmlFor={`r${id}`}>Reason</label><input id={`r${id}`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What’s wrong with this review?" required minLength={3} style={{ maxWidth: 280 }} /><button className="btn sm">Send</button>{state !== "open" && <span className="err">{state}</span>}</form>;
}
