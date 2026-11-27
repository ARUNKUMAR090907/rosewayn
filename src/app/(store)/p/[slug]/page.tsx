import Link from "next/link";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import type { Metadata } from "next";
import ProductBuy from "@/components/ProductBuy";
import ProductCard from "@/components/ProductCard";
import ReportReview from "@/components/ReportReview";
import { getProductBySlug, relatedProducts, routinePairings } from "@/server/catalog";
import { reviewsForProduct } from "@/server/engagement";
import { getAllSettings } from "@/server/settings";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { resolveSession, COOKIE_CUSTOMER } from "@/lib/session";

type P = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { slug } = await params; const p = await getProductBySlug(slug);
  if (!p) return { title: "Product not found", robots: { index: false } };
  const img = p.media.find((m: any) => m.kind === "image");
  return { title: p.seo_title || p.name, description: p.seo_description || p.short_description || undefined, alternates: { canonical: `/p/${p.slug}` }, openGraph: { title: p.seo_title || p.name, description: p.seo_description || p.short_description || undefined, images: img ? [`/api/media/${img.id}?w=1200`] : undefined } };
}

export default async function ProductPage({ params }: P) {
  const { slug } = await params;
  const p: any = await getProductBySlug(slug);
  if (!p) notFound();
  const jar = await cookies();
  const sess = await resolveSession(jar.get(COOKIE_CUSTOMER)?.value, "customer").catch(() => null);
  const [related, pairings, reviews, s, zone] = await Promise.all([
    relatedProducts(p.id), routinePairings(p.id), reviewsForProduct(p.id), getAllSettings(),
    db.query("SELECT est_days_min, est_days_max, flat_rate_paise, free_threshold_paise FROM shipping_zones WHERE is_default AND is_active LIMIT 1").then((r) => r.rows[0]),
  ]);
  const wished = sess ? (await db.query("SELECT 1 FROM wishlist_items WHERE user_id = $1 AND product_id = $2", [sess.user.id, p.id])).rowCount! > 0 : false;
  const delivery = zone ? `Typical delivery in ${zone.est_days_min}–${zone.est_days_max} working days once dispatched (estimate; exact timing depends on your PIN code).` : null;
  const prices = p.variants.map((v: any) => v.price_paise);
  const anyBuyable = p.variants.some((v: any) => v.purchasable);
  const img = p.media.find((m: any) => m.kind === "image");
  // Structured data comes only from real catalogue data. Ratings appear only if approved, verified-purchase reviews exist.
  const ld: any = {
    "@context": "https://schema.org", "@type": "Product", name: p.name, description: p.short_description || undefined, brand: p.brand ? { "@type": "Brand", name: p.brand } : undefined,
    image: img ? [`${env().origin}/api/media/${img.id}?w=1200`] : undefined, sku: p.variants[0]?.sku,
    offers: { "@type": "AggregateOffer", priceCurrency: "INR", lowPrice: (Math.min(...prices) / 100).toFixed(2), highPrice: (Math.max(...prices) / 100).toFixed(2), offerCount: p.variants.length, availability: anyBuyable ? "https://schema.org/InStock" : "https://schema.org/OutOfStock", url: `${env().origin}/p/${p.slug}` },
  };
  if (p.review_summary.count > 0) ld.aggregateRating = { "@type": "AggregateRating", ratingValue: p.review_summary.average, reviewCount: p.review_summary.count };
  const rows: [string, string | null][] = [["Net quantity", p.net_quantity_text], ["Country of origin", p.country_of_origin], ["Shelf life", p.shelf_life_text]];
  return (
    <div className="wrap section">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld).replace(/</g, "\\u003c") }} />
      <nav className="crumbs" aria-label="Breadcrumb"><Link href="/">Home</Link> / <Link href="/shop">Shop</Link>{p.category_slug && <> / <Link href={`/shop?category=${p.category_slug}`}>{p.category_name}</Link></>}</nav>
      <div style={{ marginBottom: 20 }}>
        {p.brand && <div className="eyebrow">{p.brand}</div>}
        <h1 style={{ marginBottom: 6 }}>{p.name}</h1>
        {p.review_summary.count > 0 && <a href="#reviews" className="small"><span className="stars" aria-hidden>{"★".repeat(Math.round(p.review_summary.average))}</span> {p.review_summary.average} ({p.review_summary.count} verified review{p.review_summary.count > 1 ? "s" : ""})</a>}
        {p.short_description && <p className="muted" style={{ maxWidth: 640 }}>{p.short_description}</p>}
      </div>
      <ProductBuy productId={p.id} productName={p.name} variants={p.variants.map((v: any) => ({ ...v, expiry_date: v.expiry_date ? new Date(v.expiry_date).toISOString() : null }))} media={p.media} maxQty={s.inventory.max_qty_per_line} wishlisted={wished} signedIn={!!sess} delivery={delivery} />

      <section style={{ marginTop: 40, maxWidth: 800 }} aria-label="Product details">
        {p.description && <details className="acc" open><summary>About this product</summary><p style={{ whiteSpace: "pre-line" }}>{p.description}</p></details>}
        {p.ingredients_text && <details className="acc"><summary>Ingredients</summary><p style={{ whiteSpace: "pre-line" }}>{p.ingredients_text}</p></details>}
        {p.usage_instructions && <details className="acc"><summary>How to use</summary><p style={{ whiteSpace: "pre-line" }}>{p.usage_instructions}</p></details>}
        {p.warnings && <details className="acc"><summary>Warnings &amp; precautions</summary><p style={{ whiteSpace: "pre-line" }}>{p.warnings}</p></details>}
        <details className="acc"><summary>Product information</summary>
          <dl className="small">{rows.filter(([, v]) => v).map(([k, v]) => <div key={k} className="row" style={{ gap: 8 }}><dt style={{ fontWeight: 600, minWidth: 150 }}>{k}</dt><dd style={{ margin: 0 }}>{v}</dd></div>)}
            {p.manufacturer_name && <div className="row" style={{ gap: 8 }}><dt style={{ fontWeight: 600, minWidth: 150 }}>Manufactured by</dt><dd style={{ margin: 0 }}>{p.manufacturer_name}{p.manufacturer_address ? `, ${p.manufacturer_address}` : ""}</dd></div>}
            {p.importer_name && <div className="row" style={{ gap: 8 }}><dt style={{ fontWeight: 600, minWidth: 150 }}>Imported by</dt><dd style={{ margin: 0 }}>{p.importer_name}{p.importer_address ? `, ${p.importer_address}` : ""}</dd></div>}
          </dl>
          {!p.manufacturer_name && !p.country_of_origin && !p.net_quantity_text && <p className="small muted">Detailed product information will be shown here once supplied by the brand.</p>}
        </details>
        {p.skin_types?.length > 0 && <p className="small muted" style={{ marginTop: 12 }}>Labelled for: {p.skin_types.join(", ")} skin. This is general guidance from the product label, not medical advice. Patch-test new products.</p>}
      </section>

      {pairings.length > 0 && <section style={{ marginTop: 40 }}><h2>Pairs well in a routine</h2><div className="pgrid">{pairings.slice(0, 4).map((x: any) => <ProductCard key={x.id} p={x} />)}</div></section>}

      <section id="reviews" style={{ marginTop: 40, maxWidth: 800 }}>
        <h2>Verified reviews</h2>
        {reviews.length === 0 ? <p className="muted">No reviews yet. Only customers who bought and received this product can review it.</p> : reviews.map((r: any) => (
          <article key={r.id} className="card" style={{ marginBottom: 12 }}>
            <div className="stars" aria-label={`${r.rating} out of 5`}>{"★".repeat(r.rating)}<span style={{ color: "#d9cfc9" }}>{"★".repeat(5 - r.rating)}</span></div>
            {r.title && <h3 style={{ margin: "6px 0" }}>{r.title}</h3>}<p style={{ whiteSpace: "pre-line" }}>{r.body}</p>
            <div className="small muted row between"><span>{r.author} · verified purchase · {new Date(r.created_at).toLocaleDateString("en-IN")}</span><ReportReview id={r.id} /></div>
          </article>))}
      </section>

      {related.length > 0 && <section style={{ marginTop: 40 }}><h2>You may also like</h2><div className="pgrid">{related.map((x: any) => <ProductCard key={x.id} p={x} />)}</div></section>}
    </div>
  );
}
