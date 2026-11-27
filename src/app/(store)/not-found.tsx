import Link from "next/link";
export default function NotFound() {
  return <div className="wrap empty"><h1>We couldn’t find that page</h1><p className="muted">It may have moved, or the link may be incorrect.</p><Link className="btn" href="/shop">Shop beauty</Link></div>;
}
