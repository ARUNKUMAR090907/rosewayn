import type { Metadata } from "next";
import { cookies } from "next/headers";
import AdminLogin from "@/components/admin/AdminLogin";
import AdminNav from "@/components/admin/AdminNav";
import { can, type Permission } from "@/lib/rbac";
import { COOKIE_ADMIN, resolveSession } from "@/lib/session";
import { env } from "@/lib/env";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin" }, robots: { index: false, follow: false } };
const STAFF = ["owner", "catalog_manager", "order_manager"];
export const NAV: { href: string; label: string; perm: Permission }[] = [
  { href: "/admin", label: "Dashboard", perm: "reports:read" }, { href: "/admin/orders", label: "Orders", perm: "orders:read" }, { href: "/admin/payments", label: "Payments", perm: "payments:verify" },
  { href: "/admin/products", label: "Products", perm: "catalog:write" }, { href: "/admin/inventory", label: "Inventory", perm: "inventory:write" }, { href: "/admin/media", label: "Media", perm: "media:write" },
  { href: "/admin/content", label: "Homepage & pages", perm: "content:write" }, { href: "/admin/promotions", label: "Promotions & shipping", perm: "promotions:write" }, { href: "/admin/reviews", label: "Reviews", perm: "reviews:moderate" },
  { href: "/admin/customers", label: "Customers", perm: "customers:read" }, { href: "/admin/consent", label: "Consent & messages", perm: "consent:manage" }, { href: "/admin/exports", label: "Exports", perm: "export:orders" },
  { href: "/admin/audit", label: "Audit log", perm: "audit:read" }, { href: "/admin/users", label: "Staff", perm: "users:manage" }, { href: "/admin/payment-settings", label: "Payment destination", perm: "payment_settings:write" }, { href: "/admin/settings", label: "Settings", perm: "settings:write" },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await resolveSession((await cookies()).get(COOKIE_ADMIN)?.value, "admin").catch(() => null);
  if (!s || !STAFF.includes(s.user.role)) return <AdminLogin stage="login" />;
  // Staff who have signed in with a password but not finished MFA only ever see the MFA step.
  if (!s.mfa_verified && env().requireMfa) return <AdminLogin stage={s.user.mfa_enabled ? "mfa" : "enroll"} />;
  const links = NAV.filter((n) => can(s.user.role as any, n.perm));
  return (
    <div className="admin">
      <aside>
        <AdminNav links={links} userEmail={s.user.email} userRole={s.user.role} />
      </aside>
      <main id="main">{children}</main>
    </div>
  );
}
