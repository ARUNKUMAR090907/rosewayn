import type { Metadata } from "next";
import { cookies } from "next/headers";
import CheckoutClient from "@/components/CheckoutClient";
import { db } from "@/lib/db";
import { resolveSession, COOKIE_CUSTOMER } from "@/lib/session";
import { loyaltyBalance } from "@/server/loyalty";
export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };

export default async function Checkout({ searchParams }: { searchParams: Promise<{ ref?: string }> }) {
  const sp = await searchParams;
  const jar = await cookies();
  const s = await resolveSession(jar.get(COOKIE_CUSTOMER)?.value, "customer").catch(() => null);
  const saved = s ? (await db.query("SELECT id, full_name, phone, line1, line2, landmark, city, state, pincode FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC LIMIT 10", [s.user.id])).rows : [];
  const points = s ? await loyaltyBalance(db, s.user.id) : 0;
  return <CheckoutClient email={s?.user.email ?? ""} saved={saved} points={points} referral={sp.ref && /^[A-Za-z0-9]{4,24}$/.test(sp.ref) ? sp.ref : null} />;
}
