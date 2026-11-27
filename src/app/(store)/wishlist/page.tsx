import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import ProductCard from "@/components/ProductCard";
import { resolveSession, COOKIE_CUSTOMER } from "@/lib/session";
import { wishlistProducts } from "@/server/engagement";
import WishlistActions from "@/components/WishlistActions";
export const metadata: Metadata = { title: "Wishlist", robots: { index: false } };
export default async function Wishlist() {
  const s = await resolveSession((await cookies()).get(COOKIE_CUSTOMER)?.value, "customer").catch(() => null);
  if (!s) return <div className="wrap section empty"><h1>Your wishlist</h1><p className="muted">Sign in to save the things you love and move them to your bag in one tap.</p><Link className="btn" href="/login?next=/wishlist">Sign in</Link></div>;
  const items = await wishlistProducts(s.user.id);
  if (!items.length) return <div className="wrap section empty"><h1>Your wishlist is empty</h1><p className="muted">Tap the heart on any product to save it here.</p><Link className="btn" href="/shop">Shop beauty</Link></div>;
  return <div className="wrap section"><h1>Your wishlist</h1><div className="pgrid">{items.map((p: any) => <div key={p.id}>{p.unavailable ? <div className="card"><strong>{p.name}</strong><p className="small muted">No longer available</p></div> : <ProductCard p={p} />}<WishlistActions productId={p.id} variantId={p.default_variant_id} /></div>)}</div></div>;
}
