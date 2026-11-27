import type { Metadata, Viewport } from "next";
import "./globals.css";
import { getAllSettings } from "@/server/settings";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const s = await getAllSettings().catch(() => null);
  const name = s?.brand.name ?? "Store";
  return {
    metadataBase: new URL(env().origin),
    title: { default: `${name} — ${s?.brand.tagline || "Beauty"}`, template: `%s | ${name}` },
    description: s?.brand.tagline || "Makeup and skincare, delivered across India.",
    openGraph: { siteName: name, type: "website", locale: "en_IN" },
  };
}
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#3f1d38" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const s = await getAllSettings().catch(() => null);
  const c = s?.brand.colors;
  const style = c ? ({ "--ivory": c.ivory, "--blush": c.blush, "--rose": c.rose, "--plum": c.plum, "--gold": c.gold } as React.CSSProperties) : undefined;
  return (
    <html lang="en-IN" style={style}>
      <body>{children}</body>
    </html>
  );
}
