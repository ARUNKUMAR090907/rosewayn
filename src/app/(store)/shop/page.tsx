import Link from "next/link";
import type { Metadata } from "next";
import ProductCard from "@/components/ProductCard";
import { filterFacets, listCategories, listProducts, SORTS, zeroResultSuggestions, type Sort } from "@/server/catalog";
import { db } from "@/lib/db";
import { formatINR } from "@/lib/money";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? v.split(",") : []).filter(Boolean);
const int = (v: string | string[] | undefined) => { const s = one(v); return s && /^\d+$/.test(s) ? Number(s) : undefined; };

export async function generateMetadata({ searchParams }: { searchParams: Promise<SP> }): Promise<Metadata> {
  const sp = await searchParams; const q = one(sp.q); const cat = one(sp.category);
  const canonical = cat && !q ? `/shop?category=${encodeURIComponent(cat)}` : "/shop";
  // Filtered / searched / paginated listings are not separate pages for search engines.
  return { title: q ? `Search: ${q}` : cat ? cat.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Shop beauty", alternates: { canonical }, robots: q || Object.keys(sp).some((k) => !["category"].includes(k)) ? { index: false, follow: true } : undefined };
}

export default async function Shop({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const sort = (SORTS as readonly string[]).includes(one(sp.sort) ?? "") ? (one(sp.sort) as Sort) : undefined;
  const f = { q: one(sp.q)?.slice(0, 80), category: one(sp.category), type: many(sp.type), skin: many(sp.skin), finish: many(sp.finish), shade: many(sp.shade), min: int(sp.min) != null ? int(sp.min)! * 100 : undefined, max: int(sp.max) != null ? int(sp.max)! * 100 : undefined, availability: one(sp.availability) === "in_stock" ? ("in_stock" as const) : ("all" as const), sort, page: int(sp.page) ?? 1 };
  const [res, facets, cats] = await Promise.all([listProducts(f), filterFacets(), listCategories(db, { onlyActive: true })]);
  const none = res.total === 0 ? await zeroResultSuggestions(f.q) : null;
  const active = cats.find((c: any) => c.slug === f.category);

  const qs = (over: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : v])), ...over })) if (v) u.set(k, v);
    const s = u.toString(); return "/shop" + (s ? `?${s}` : "");
  };
  const Check = ({ name, items }: { name: string; items: { v: string; n: number }[] }) => items.length ? (
    <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend style={{ fontWeight: 600, marginBottom: 6 }}>{name === "type" ? "Product type" : name === "skin" ? "Skin type" : name === "finish" ? "Finish" : "Shade family"}</legend>
      {items.map((i) => <label key={i.v} className="check" style={{ marginBottom: 4 }}><input type="checkbox" name={name} value={i.v} defaultChecked={(f as any)[name]?.includes(i.v)} /> <span>{i.v} <span className="muted small">({i.n})</span></span></label>)}</fieldset>) : null;

  return (
    <div className="wrap section">
      <nav className="crumbs" aria-label="Breadcrumb"><Link href="/">Home</Link> / <Link href="/shop">Shop</Link>{active && <> / {active.name}</>}</nav>
      <h1>{f.q ? <>Results for “{f.q}”</> : active ? active.name : "Shop beauty"}</h1>
      {active?.description && <p className="muted">{active.description}</p>}
      <div className="shop-layout">
        <form method="get" className="filters" aria-label="Filters">
          {f.category && <input type="hidden" name="category" value={f.category} />}
          <div className="field"><label htmlFor="q">Search</label><input id="q" name="q" type="search" defaultValue={f.q} placeholder="Name, brand, ingredient, shade" /></div>
          <Check name="type" items={facets.types} />
          <Check name="skin" items={facets.skinTypes} />
          <Check name="finish" items={facets.finishes} />
          <Check name="shade" items={facets.shadeFamilies} />
          <div className="field"><label>Price (₹)</label><div className="row"><input name="min" inputMode="numeric" placeholder={facets.price?.lo != null ? String(Math.floor(facets.price.lo / 100)) : "Min"} defaultValue={int(sp.min)} aria-label="Minimum price in rupees" /><input name="max" inputMode="numeric" placeholder={facets.price?.hi != null ? String(Math.ceil(facets.price.hi / 100)) : "Max"} defaultValue={int(sp.max)} aria-label="Maximum price in rupees" /></div></div>
          <label className="check"><input type="checkbox" name="availability" value="in_stock" defaultChecked={f.availability === "in_stock"} /> In stock only</label>
          <div className="field"><label htmlFor="sort">Sort by</label><select id="sort" name="sort" defaultValue={f.sort ?? "relevance"}>
            <option value="relevance">Relevance</option><option value="popular">Most popular</option><option value="new">New arrivals</option><option value="price_asc">Price: low to high</option><option value="price_desc">Price: high to low</option></select></div>
          <div className="row"><button className="btn" type="submit">Apply</button><Link className="btn ghost" href={f.category ? `/shop?category=${f.category}` : "/shop"}>Clear</Link></div>
        </form>
        <div>
          <p className="muted small" role="status">{res.total} product{res.total === 1 ? "" : "s"}</p>
          {res.total > 0 ? <div className="pgrid">{res.items.map((p: any, i: number) => <ProductCard key={p.id} p={p} priority={i < 4} />)}</div> : (
            <div className="empty card">
              <h2>No matches{f.q ? ` for “${f.q}”` : ""}</h2>
              <p className="muted">Try fewer filters, check the spelling, or start from one of these.</p>
              {none?.alternativeTerms?.length ? <p>Try a single word: {none.alternativeTerms.map((t) => <Link key={t.term} href={`/shop?q=${encodeURIComponent(t.term)}`} style={{ marginRight: 10 }}>{t.term} ({t.count})</Link>)}</p> : null}
              <div className="chips" style={{ justifyContent: "center", marginBottom: 20 }}>{(none?.categories ?? cats.slice(0, 6)).map((c: any) => <Link key={c.slug} className="chip" href={`/shop?category=${c.slug}`}>{c.name}</Link>)}</div>
              {none?.products?.length ? <><h3>You might like</h3><div className="pgrid">{none.products.slice(0, 4).map((p: any) => <ProductCard key={p.id} p={p} />)}</div></> : null}
              <p style={{ marginTop: 20 }}><Link className="btn" href="/finder">Find my routine</Link></p>
            </div>)}
          {res.pages > 1 && (
            <nav className="row" style={{ justifyContent: "center", marginTop: 28 }} aria-label="Pagination">
              {res.page > 1 && <Link className="btn ghost sm" href={qs({ page: String(res.page - 1) })} rel="prev">Previous</Link>}
              <span className="small muted">Page {res.page} of {res.pages}</span>
              {res.page < res.pages && <Link className="btn ghost sm" href={qs({ page: String(res.page + 1) })} rel="next">Next</Link>}
            </nav>)}
        </div>
      </div>
      <span hidden>{formatINR(0)}</span>
    </div>
  );
}
