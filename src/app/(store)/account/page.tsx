import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import AccountClient from "@/components/AccountClient";
import { resolveSession, COOKIE_CUSTOMER } from "@/lib/session";
export const metadata: Metadata = { title: "My account", robots: { index: false, follow: false } };
export default async function Account() {
  const s = await resolveSession((await cookies()).get(COOKIE_CUSTOMER)?.value, "customer").catch(() => null);
  if (!s) redirect("/login?next=/account");
  return <AccountClient user={{ name: s.user.name, email: s.user.email, referral_code: s.user.referral_code }} />;
}
