import Link from "next/link";
import { getHome } from "@/server/content";
import HeroVideo from "@/components/HeroVideo";
import ProductCard from "@/components/ProductCard";
import { formatINR } from "@/lib/money";

const DEFAULT_ORDER = ["hero", "categories", "routines", "new_arrivals", "bestsellers", "shop_the_look", "ingredients", "brand_story", "testimonials"];

export default async function Home() {
  const h = await getHome();
  const configured = h.sections as any[];
  const order = configured.length ? configured : DEFAULT_ORDER.map((kind) => ({ kind, id: kind, title: null, subtitle: null, config: {} }));
  return (
    <>
      {order.map((sec) => <Section key={sec.id} sec={sec} h={h} />)}
    </>
  );
}

function Head({ eyebrow, title, subtitle, href, cta }: { eyebrow?: string; title: string; subtitle?: string | null; href?: string; cta?: string }) {
  return (
    <div className="row between wrapflex" style={{ alignItems: "end", marginBottom: 20 }}>
      <div><div className="eyebrow">{eyebrow}</div><h2 style={{ margin: 0 }}>{title}</h2>{subtitle && <p className="muted" style={{ margin: "8px 0 0" }}>{subtitle}</p>}</div>
      {href && <Link href={href} className="btn ghost sm">{cta ?? "View all"}</Link>}
    </div>
  );
}

function Section({ sec, h }: { sec: any; h: Awaited<ReturnType<typeof getHome>> }) {
  const t = sec.title as string | null, st = sec.subtitle as string | null;
  switch (sec.kind) {
    case "hero": {
      const hero = h.hero;
      return (
        <section className="hero" aria-label="Featured">
          <HeroVideo src={hero.video?.src ?? null} mime={hero.video?.mime} poster={hero.poster?.src ?? null} alt={hero.poster?.alt ?? ""} fx={hero.poster?.fx} fy={hero.poster?.fy} />
          {(hero.video?.isPlaceholder || hero.poster?.isPlaceholder) && <span className="placeholder-tag">Placeholder media — replace in Admin → Media</span>}
          <div className="copy">
            <h1>{hero.headline}</h1>
            {hero.subhead && <p style={{ fontSize: "1.1rem", maxWidth: 520 }}>{hero.subhead}</p>}
            <div className="ctas">
              <Link href="/shop" className="btn light">{hero.cta_primary_label || "Shop Beauty"}</Link>
              <Link href="/finder" className="btn ghost">{hero.cta_secondary_label || "Find My Routine"}</Link>
            </div>
          </div>
        </section>
      );
    }
    case "categories":
      if (!h.categories.length) return null;
      return (
        <section className="section"><div className="wrap">
          <Head eyebrow="Shop by category" title={t || "Find your favourites"} subtitle={st} />
          <div className="tiles">{h.categories.filter((c: any) => !c.parent_id).slice(0, 8).map((c: any) => <Link key={c.id} href={`/shop?category=${c.slug}`} className="tile">{c.name}</Link>)}</div>
        </div></section>
      );
    case "routines":
      if (!h.routines.length) return null;
      return (
        <section className="section" style={{ background: "var(--blush)" }}><div className="wrap">
          <Head eyebrow="Curated routines" title={t || "Routines, simplified"} subtitle={st || "Small, considered sets you can build on."} href="/finder" cta="Find my routine" />
          <div className="grid g3">{h.routines.map((r: any) => (
            <article key={r.id} className="card"><h3>{r.name}</h3>{r.description && <p className="muted small">{r.description}</p>}
              <ol className="small" style={{ paddingLeft: 18 }}>{r.steps.map((s: any, i: number) => <li key={i}>{s.label}: <Link href={`/p/${s.slug}`}>{s.name}</Link></li>)}</ol></article>
          ))}</div>
        </div></section>
      );
    case "new_arrivals":
      if (!h.newArrivals.length) return null;
      return (
        <section className="section"><div className="wrap"><Head eyebrow="Just in" title={t || "New arrivals"} subtitle={st} href="/shop?sort=new" />
          <div className="pgrid">{h.newArrivals.slice(0, 8).map((p: any, i: number) => <ProductCard key={p.id} p={p} priority={i < 2} />)}</div></div></section>
      );
    case "bestsellers":
      // Only products with real, verified sales appear here. No sales yet → the section simply doesn't render.
      if (!h.bestsellers.length) return null;
      return (
        <section className="section"><div className="wrap"><Head eyebrow="Most loved" title={t || "Bestsellers"} subtitle={st || "Ranked by confirmed orders."} href="/shop?sort=popular" />
          <div className="pgrid">{h.bestsellers.slice(0, 8).map((p: any) => <ProductCard key={p.id} p={p} />)}</div></div></section>
      );
    case "shop_the_look":
      if (!h.looks.length) return null;
      return (
        <section className="section" style={{ background: "#fff" }}><div className="wrap"><Head eyebrow="Shop the look" title={t || "Get the look"} subtitle={st} />
          <div className="grid g3">{h.looks.map((l: any) => (
            <article key={l.id} className="card" style={{ padding: 0, overflow: "hidden" }}>
              {l.image && /* eslint-disable-next-line @next/next/no-img-element */ <img src={l.image} alt={l.title} loading="lazy" style={{ aspectRatio: "4/3", objectFit: "cover", width: "100%" }} />}
              <div style={{ padding: 18 }}><h3>{l.title}</h3>{l.description && <p className="small muted">{l.description}</p>}
                <ul className="small" style={{ listStyle: "none", padding: 0, margin: 0 }}>{l.items.map((it: any) => (
                  <li key={it.product_id} className="row between" style={{ padding: "6px 0", borderTop: "1px solid var(--line)" }}>
                    <Link href={`/p/${it.slug}`}>{it.name}{it.variant_name && it.variant_name !== "Default" ? ` — ${it.variant_name}` : ""}</Link>
                    <span>{it.purchasable ? formatINR(it.price_paise) : <em className="muted">Sold out</em>}</span></li>))}</ul></div>
            </article>))}</div></div></section>
      );
    case "ingredients":
      if (!h.ingredientGuides.length) return null;
      return (
        <section className="section"><div className="wrap"><Head eyebrow="Ingredient guide" title={t || "Know what’s in it"} subtitle={st} />
          <div className="grid g3">{h.ingredientGuides.map((g: any) => <article key={g.slug} className="card"><h3>{g.name}</h3><p className="small muted">{g.summary}</p></article>)}</div></div></section>
      );
    case "brand_story": {
      const body = sec.config?.body as string | undefined;
      if (!body) return null; // shown only when the owner has written it
      return <section className="section"><div className="wrap" style={{ maxWidth: 760 }}><div className="eyebrow">Our story</div><h2>{t || "About us"}</h2><p>{body}</p><Link href="/about" className="btn ghost">Read more</Link></div></section>;
    }
    case "testimonials":
      if (!h.testimonials.length) return null; // approved, supplied testimonials only
      return (
        <section className="section" style={{ background: "var(--blush)" }}><div className="wrap"><Head eyebrow="Kind words" title={t || "What customers say"} />
          <div className="grid g3">{h.testimonials.map((q: any, i: number) => <figure key={i} className="card" style={{ margin: 0 }}><blockquote style={{ margin: 0, fontFamily: "var(--serif)", fontSize: "1.1rem" }}>“{q.quote}”</blockquote><figcaption className="small muted" style={{ marginTop: 10 }}>— {q.author}{q.source ? `, ${q.source}` : ""}</figcaption></figure>)}</div></div></section>
      );
    case "banner":
      return t ? <section className="section"><div className="wrap center"><h2>{t}</h2>{st && <p className="muted">{st}</p>}{sec.config?.href && <Link className="btn" href={sec.config.href}>{sec.config.cta || "Shop now"}</Link>}</div></section> : null;
    default: return null;
  }
}
