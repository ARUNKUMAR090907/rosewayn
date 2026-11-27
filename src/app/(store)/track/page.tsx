import type { Metadata } from "next";
import TrackClient from "@/components/TrackClient";
export const metadata: Metadata = { title: "Track an order", robots: { index: false } };
export default function Track() { return <TrackClient />; }
