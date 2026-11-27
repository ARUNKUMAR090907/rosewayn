import type { MetadataRoute } from "next";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
export const dynamic = "force-dynamic";
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const o = env().origin;
  const prods = (await db.query("SELECT slug, updated_at FROM products WHERE status = 'active' AND NOT is_sample")).rows;
  const cats = (await db.query("SELECT slug FROM categories WHERE is_active")).rows;
  const pages = (await db.query("SELECT slug FROM pages WHERE is_published")).rows;
  return [
    { url: o + "/" }, { url: o + "/shop" }, { url: o + "/finder" }, { url: o + "/kit" }, { url: o + "/shades" },
    ...cats.map((c: any) => ({ url: `${o}/shop?category=${c.slug}` })),
    ...pages.map((p: any) => ({ url: `${o}/${p.slug}` })),
    ...prods.map((p: any) => ({ url: `${o}/p/${p.slug}`, lastModified: p.updated_at })),
  ];
}
