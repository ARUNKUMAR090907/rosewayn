export default function Loading() {
  return <div className="wrap section" aria-busy="true" aria-live="polite"><div className="skeleton" style={{ height: 40, width: "40%", marginBottom: 20 }} /><div className="pgrid">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="skeleton" style={{ aspectRatio: "4/5" }} />)}</div><span className="sr-only">Loading…</span></div>;
}
