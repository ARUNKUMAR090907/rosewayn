import type { Metadata } from "next";
import OrderClient from "@/components/OrderClient";
export const metadata: Metadata = { title: "Your order", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default async function OrderPage({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<{ t?: string }> }) {
  const { number } = await params; const { t } = await searchParams;
  return <OrderClient number={number.toUpperCase()} token={t ?? null} />;
}
