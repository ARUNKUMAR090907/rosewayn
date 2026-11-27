import type { Metadata } from "next";
import UnsubClient from "@/components/UnsubClient";
export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };
export default async function Unsub({ searchParams }: { searchParams: Promise<{ t?: string }> }) { return <UnsubClient token={(await searchParams).t ?? ""} />; }
