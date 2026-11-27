import type { Metadata } from "next";
import { cookies } from "next/headers";
import FinderClient from "@/components/FinderClient";
import { resolveSession, COOKIE_CUSTOMER } from "@/lib/session";
export const metadata: Metadata = { title: "Find my routine", description: "Answer a few questions and get a suggested routine from products in stock." };
export default async function Finder() { const s = await resolveSession((await cookies()).get(COOKIE_CUSTOMER)?.value, "customer").catch(() => null); return <FinderClient signedIn={!!s} />; }
