import Link from "next/link";
import { formatINR } from "@/lib/money";

export type CardItem = { id: string; slug: string; name: string; brand?: string | null; min_price?: number; max_price?: number; compare_at?: number | null; image_id?: string | null; image_alt?: string | null; in_stock?: boolean; is_new?: boolean; swatches?: string[] | null; [k: string]: any };

export default function ProductCard({ p, priority = false }: { p: CardItem; priority?: boolean }) {
  const price = p.min_price ?? p.price_paise;
  const soldOut = p.in_stock === false || p.available_units === 0 || p.manual_unavailable === true;
  const isNew = p.is_new ?? (p.created_at ? Date.now() - new Date(p.created_at).getTime() < 30 * 86400_000 : false);
  return (
    <Link href={`/p/${p.slug}`} className="pcard" aria-label={`${p.name}${soldOut ? ", sold out" : ""}`}>
      <div className="img">
        {p.image_id ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/media/${p.image_id}?w=640`} srcSet={`/api/media/${p.image_id}?w=320 320w, /api/media/${p.image_id}?w=640 640w, /api/media/${p.image_id}?w=1200 1200w`} sizes="(min-width:1000px) 25vw, (min-width:700px) 33vw, 50vw" alt={p.image_alt || p.name} loading={priority ? "eager" : "lazy"} width={640} height={800} /> : null}
        {soldOut ? <span className="tag out">Sold out</span> : isNew ? <span className="tag">New</span> : null}
      </div>
      <div className="name">{p.name}</div>
      {p.brand && <div className="small muted">{p.brand}</div>}
      {price != null && <div className="price">{p.max_price && p.max_price !== p.min_price ? "From " : ""}{formatINR(price)}{p.compare_at && p.compare_at > (price ?? 0) ? <span className="was">{formatINR(p.compare_at)}</span> : null}</div>}
    </Link>
  );
}
