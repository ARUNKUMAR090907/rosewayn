import Link from "next/link";
import { cookies } from "next/headers";
import Header from "@/components/Header";
import { getAllSettings } from "@/server/settings";
import { db } from "@/lib/db";
import { resolveSession, COOKIE_CUSTOMER } from "@/lib/session";
import { listCategories } from "@/server/catalog";

export default async function StoreLayout({ children }: { children: React.ReactNode }) {
  const s = await getAllSettings();
  const jar = await cookies();
  const sess = await resolveSession(jar.get(COOKIE_CUSTOMER)?.value, "customer").catch(() => null);
  const custom = (await db.query("SELECT label, href FROM nav_items WHERE is_active ORDER BY position, label")).rows as { label: string; href: string }[];
  const cats = custom.length ? [] : (await listCategories(db, { onlyActive: true })).filter((c: any) => !c.parent_id && c.product_count > 0).slice(0, 6).map((c: any) => ({ label: c.name, href: `/shop?category=${c.slug}` }));
  const nav = [...(custom.length ? custom : [{ label: "Shop all", href: "/shop" }, ...cats]), { label: "Find my routine", href: "/finder" }];
  const a = s.announcement;
  return (
    <>
      <a href="#main" className="skip">Skip to content</a>
      {a.enabled && a.text && <div className="announce" role="note">{a.href ? <Link href={a.href}>{a.text}</Link> : a.text}</div>}
      <Header brand={s.brand.name} nav={nav} signedIn={!!sess} />
      <main id="main">{children}</main>
      <footer className="footer">
        <div className="wrap">
          <div className="grid g3">
            <div><h3>{s.brand.name}</h3><p className="small">{s.brand.tagline}</p>
              {s.brand.is_temporary && <p className="small" style={{ opacity: .8 }}>Temporary brand name — editable in Admin → Homepage.</p>}</div>
            <div><h3>Help</h3><Link href="/faq">FAQ</Link><Link href="/shipping">Shipping</Link><Link href="/returns">Returns</Link><Link href="/track">Track an order</Link><Link href="/contact">Contact</Link></div>
            <div><h3>Explore</h3><Link href="/finder">Routine finder</Link><Link href="/kit">Build my kit</Link><Link href="/shades">Shade explorer</Link><Link href="/samples">Samples</Link><Link href="/about">About</Link></div>
            <div><h3>Contact</h3>{s.contact.email && <p className="small">{s.contact.email}</p>}{s.contact.phone && <p className="small">{s.contact.phone}</p>}{s.contact.address && <p className="small">{s.contact.address}</p>}{s.contact.hours && <p className="small">{s.contact.hours}</p>}
              {!s.contact.email && !s.contact.phone && <p className="small">Contact details will appear here once the store owner adds them.</p>}</div>
          </div>
          <p className="small" style={{ marginTop: 28, opacity: .8 }}>
            <Link href="/privacy" style={{ display: "inline", marginRight: 16 }}>Privacy</Link><Link href="/terms" style={{ display: "inline" }}>Terms</Link>
            {s.business.legal_name && <span style={{ marginLeft: 16 }}>© {new Date().getFullYear()} {s.business.legal_name}</span>}
          </p>
        </div>
      </footer>
    </>
  );
}
