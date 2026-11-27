export type Role = "customer" | "owner" | "catalog_manager" | "order_manager";
export type StaffRole = Exclude<Role, "customer">;

export type Permission =
  | "catalog:write"      // products, variants, categories, tags, SEO
  | "media:write"        // upload / replace / delete media, hero video
  | "inventory:write"
  | "content:write"      // homepage sections, nav, banners, routines, looks, pages (non-legal copy)
  | "promotions:write"   // coupons, bundles, scheduled promotions, shipping thresholds
  | "reviews:moderate"
  | "orders:read"
  | "orders:write"       // fulfilment, notes, cancellations, returns
  | "payments:verify"    // approve/reject UPI payments, reconcile
  | "refunds:record"
  | "customers:read"
  | "consent:manage"
  | "reports:read"
  | "reports:catalog"
  | "export:orders"
  | "export:catalog"
  | "settings:write"     // brand, shipping, tax, loyalty, retention (non-payment)
  | "payment_settings:write" // receiving UPI account. OWNER ONLY + reauth.
  | "users:manage"
  | "audit:read";

const ALL: Permission[] = [
  "catalog:write", "media:write", "inventory:write", "content:write", "promotions:write", "reviews:moderate",
  "orders:read", "orders:write", "payments:verify", "refunds:record", "customers:read", "consent:manage",
  "reports:read", "reports:catalog", "export:orders", "export:catalog", "settings:write", "payment_settings:write",
  "users:manage", "audit:read",
];

export const ROLE_PERMISSIONS: Record<StaffRole, ReadonlySet<Permission>> = {
  owner: new Set(ALL),
  catalog_manager: new Set<Permission>([
    "catalog:write", "media:write", "inventory:write", "content:write", "promotions:write", "reviews:moderate",
    "reports:catalog", "export:catalog",
  ]),
  order_manager: new Set<Permission>([
    "orders:read", "orders:write", "payments:verify", "refunds:record", "customers:read", "consent:manage",
    "reports:read", "export:orders",
  ]),
};

export const isStaffRole = (r: string): r is StaffRole => r === "owner" || r === "catalog_manager" || r === "order_manager";
export const can = (role: string, perm: Permission) => isStaffRole(role) && ROLE_PERMISSIONS[role].has(perm);
