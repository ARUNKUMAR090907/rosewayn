import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/api/", "/cart", "/checkout", "/order/", "/account", "/track", "/wishlist", "/login", "/register", "/unsubscribe"] }], sitemap: `${env().origin}/sitemap.xml` };
}
