import type { Metadata } from "next";
import CartClient from "@/components/CartClient";
export const metadata: Metadata = { title: "Your bag", robots: { index: false } };
export default function Cart() { return <CartClient />; }
