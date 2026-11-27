import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getPage, PAGE_SLUGS } from "@/server/content";
import { getAllSettings } from "@/server/settings";

export async function generateMetadata({ params }: { params: Promise<{ page: string }> }): Promise<Metadata> {
  const { page } = await params; const p = await getPage(page);
  return p ? { title: p.title, alternates: { canonical: `/${page}` } } : {};
}

export default async function Page({ params }: { params: Promise<{ page: string }> }) {
  const { page } = await params;
  if (!(PAGE_SLUGS as readonly string[]).includes(page)) notFound();
  const p = await getPage(page);
  if (!p) notFound();
  const s = await getAllSettings();
  return (
    <div className="wrap section" style={{ maxWidth: 820 }}>
      <h1>{p.title}</h1>
      {p.is_placeholder && <div className="notice warn" role="note"><strong>Draft placeholder.</strong> This page has not been reviewed by the store owner or a legal adviser. Replace it in Admin → Homepage &amp; pages before launch.</div>}
      <div className="richtext">{p.body.split(/\n{2,}/).map((para: string, i: number) => /^#{1,3} /.test(para) ? <h2 key={i}>{para.replace(/^#{1,3} /, "")}</h2> : <p key={i} style={{ whiteSpace: "pre-line" }}>{para}</p>)}</div>
      {page === "contact" && (s.contact.email || s.contact.phone) && (
        <div className="card" style={{ marginTop: 24 }}><h3>Reach us</h3>{s.contact.email && <p>Email: <a href={`mailto:${s.contact.email}`}>{s.contact.email}</a></p>}{s.contact.phone && <p>Phone: {s.contact.phone}</p>}{s.contact.hours && <p className="muted">{s.contact.hours}</p>}</div>)}
      {page === "privacy" && s.business.grievance_officer && <p className="small muted">Grievance officer: {s.business.grievance_officer}</p>}
    </div>
  );
}
