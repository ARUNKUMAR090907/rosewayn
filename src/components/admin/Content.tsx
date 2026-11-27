"use client";
import { useState } from "react";
import { del, post, put } from "../api";
import { Busy, Confirm, Field, Msg, Pill, RecordForm, Section, useLoad, type Opt } from "./Kit";

const t = (key: string, label: string, e: Partial<Field> = {}): Field => ({ key, label, type: "text", nullable: true, ...e });
const SECTION_KINDS = ["hero", "categories", "routines", "new_arrivals", "bestsellers", "shop_the_look", "ingredients", "brand_story", "testimonials", "banner"].map((v) => ({ value: v, label: v.replace(/_/g, " ") }));

/** List of records; click to edit in place; create with the same form. */
function Records({ title, rows, fields, base, label, onChange, newDefaults = {}, beforeSave }: { title: string; rows: any[]; fields: Field[]; base: string; label: (r: any) => React.ReactNode; onChange: () => void; newDefaults?: any; beforeSave?: (d: any) => any }) {
  const [edit, setEdit] = useState<string | "new" | null>(null); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  const row = edit && edit !== "new" ? rows.find((r) => r.id === edit) : null;
  return (
    <Section title={title} right={<button className="btn ghost sm" onClick={() => setEdit(edit === "new" ? null : "new")}>{edit === "new" ? "Close" : "Add"}</button>}>
      <Msg m={m} />
      {edit === "new" && <div className="card" style={{ background: "#faf6f3", marginBottom: 12 }}><RecordForm fields={fields} value={newDefaults} saveLabel="Create" onSave={async (d) => { await post(`/admin/${base}`, beforeSave ? beforeSave(d) : d); setEdit(null); onChange(); }} onCancel={() => setEdit(null)} /></div>}
      {rows.length === 0 && edit !== "new" && <p className="muted small">Nothing here yet.</p>}
      {rows.map((r) => <div key={r.id} style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
        <div className="row between wrapflex"><span>{label(r)}</span><span className="row"><button className="btn ghost sm" onClick={() => setEdit(edit === r.id ? null : r.id)}>{edit === r.id ? "Close" : "Edit"}</button><Confirm label="Delete" onConfirm={async () => { try { await del(`/admin/${base}/${r.id}`); onChange(); } catch (e: any) { setM({ k: "error", t: e.message }); } }} /></span></div>
        {row?.id === r.id && <div style={{ marginTop: 8 }}><RecordForm fields={fields} value={row} onSave={async (d) => { await put(`/admin/${base}/${r.id}`, beforeSave ? beforeSave(d) : d); onChange(); }} /></div>}</div>)}
    </Section>);
}

export default function Content() {
  const { data, err, reload } = useLoad<any>("/admin/content"); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  if (!data) return <Busy err={err} />;
  const s = data.settings; const save = (key: string) => async (d: any) => { await put(`/admin/content/settings/${key}`, { ...s[key], ...d }); reload(); };
  const colors = s.brand.colors;
  return (
    <div><h1>Homepage &amp; pages</h1><Msg m={m} />
      <Section title="Brand">
        <div className="notice info small">{s.brand.is_temporary ? "The brand name is a temporary placeholder. Set your real name here — it updates the header, footer, emails and page titles." : "Brand details."}</div>
        <RecordForm fields={[t("name", "Brand name", { nullable: false, required: true }), t("tagline", "Tagline"), { key: "is_temporary", label: "Still a temporary name", type: "bool" }]} value={s.brand} emptyStrings onSave={async (d) => { await put("/admin/content/settings/brand", { ...s.brand, ...d }); reload(); }} />
        <h3 style={{ marginTop: 16 }}>Colours</h3>
        <RecordForm fields={["ivory", "blush", "rose", "plum", "gold"].map((k) => ({ key: k, label: k, type: "hex" as const, nullable: false }))} value={colors} saveLabel="Save colours" onSave={async (d) => { await put("/admin/content/settings/brand", { ...s.brand, colors: { ...colors, ...d } }); reload(); }} />
        <p className="small muted">Keep text readable: dark plum on ivory/blush backgrounds, white on plum. Very light “plum” or very dark “ivory” will fail contrast.</p>
      </Section>
      <Section title="Announcement bar"><RecordForm fields={[{ key: "enabled", label: "Show the bar", type: "bool" }, t("text", "Text"), t("href", "Link (optional, e.g. /shop)")]} value={s.announcement} emptyStrings onSave={save("announcement")} /></Section>
      <Section title="Hero text"><p className="small muted">Choose the video and poster under Media.</p><RecordForm fields={[t("headline", "Headline", { nullable: false }), t("subhead", "Sub-headline"), t("cta_primary_label", "Primary button label"), t("cta_secondary_label", "Secondary button label")]} value={s.hero} emptyStrings onSave={save("hero")} /></Section>

      <Records title="Homepage sections (order & visibility)" rows={data.sections.map((r: any) => ({ ...r, body: r.config?.body ?? "" }))} base="sections" onChange={reload} label={(r) => <><strong>{r.position}.</strong> {r.kind.replace(/_/g, " ")} {r.title ? `— ${r.title}` : ""} {!r.is_active && <Pill s="draft" />}</>}
        fields={[{ key: "kind", label: "Section", type: "select", options: SECTION_KINDS, nullable: false }, t("title", "Title override"), t("subtitle", "Subtitle override"), { key: "position", label: "Position", type: "number" }, { key: "is_active", label: "Visible", type: "bool" }, { key: "body", label: "Brand story text (brand_story only)", type: "textarea", nullable: true }]}
        newDefaults={{ is_active: true, position: data.sections.length + 1 }} beforeSave={(d) => { const { body, ...rest } = d; return { ...rest, config: body ? { body } : {} }; }} />
      <p className="small muted" style={{ marginTop: -8 }}>With no sections configured the homepage uses a sensible default order. Sections with no real content (e.g. no testimonials approved) don’t show.</p>
      <Records title="Navigation links" rows={data.nav} base="nav" onChange={reload} label={(r) => <>{r.label} → <code>{r.href}</code></>} fields={[t("label", "Label", { nullable: false }), t("href", "Link (starts with /)", { nullable: false }), { key: "position", label: "Position", type: "number" }, { key: "is_active", label: "Visible", type: "bool" }]} newDefaults={{ is_active: true, position: data.nav.length + 1 }} />
      <Records title="Testimonials (shown only when approved)" rows={data.testimonials} base="testimonials" onChange={reload} label={(r) => <>“{r.quote.slice(0, 80)}” — {r.author} {r.approved ? <Pill s="approved" /> : <Pill s="draft" />}</>}
        fields={[{ key: "quote", label: "Quote", type: "textarea", required: true }, t("author", "Name", { nullable: false }), t("source", "Source (optional)"), { key: "approved", label: "Approved by the person quoted & ready to show", type: "bool" }]} />
      <Records title="Ingredient education" rows={data.guides} base="guides" onChange={reload} label={(r) => <>{r.name} {r.is_published ? <Pill s="active" /> : <Pill s="draft" />}</>} fields={[t("slug", "Slug (lowercase-with-dashes)", { nullable: false }), t("name", "Ingredient", { nullable: false }), { key: "summary", label: "Plain-language summary (no medical claims)", type: "textarea", required: true }, { key: "is_published", label: "Published", type: "bool" }]} />
      <RoutinesAndLooks data={data} reload={reload} />
      <Section title="Policy & information pages">
        <p className="small muted">These are placeholders until you replace them. Have a qualified adviser review Privacy, Terms, Shipping and Returns before launch. Tick “placeholder” to show a visible draft notice.</p>
        {data.pageSlugs.map((slug: string) => { const p = data.pages.find((x: any) => x.slug === slug) ?? { title: slug[0].toUpperCase() + slug.slice(1), body: "", is_published: false, is_placeholder: true }; return (
          <details key={slug} className="acc"><summary>{p.title} <span className="muted small">/{slug}</span> {!p.is_published && <Pill s="draft" />} {p.is_placeholder && <Pill s="pending" />}</summary>
            <RecordForm fields={[t("title", "Title", { nullable: false }), { key: "body", label: "Body (blank line = new paragraph; “## ” starts a heading)", type: "textarea", nullable: false }, { key: "is_published", label: "Published", type: "bool" }, { key: "is_placeholder", label: "Still a placeholder draft", type: "bool" }]} value={p} onSave={async (d) => { await put(`/admin/pages/${slug}`, d); reload(); }} /></details>); })}
      </Section>
      <span hidden>{String(!!setM)}</span>
    </div>);
}

function RoutinesAndLooks({ data, reload }: { data: any; reload: () => void }) {
  const { data: prods } = useLoad<any>("/admin/products?status=active");
  const opts: Opt[] = (prods?.products ?? []).map((p: any) => ({ value: p.id, label: p.name }));
  const rf: Field[] = [t("name", "Routine name", { nullable: false }), { key: "description", label: "Description", type: "textarea", nullable: true }, { key: "skin_types", label: "Skin types", type: "list" }, { key: "complexity", label: "Number of steps / complexity (1–10)", type: "number" }, { key: "position", label: "Position", type: "number" }, { key: "is_active", label: "Visible", type: "bool" },
    ...[1, 2, 3, 4, 5, 6].flatMap((n) => [t(`l${n}`, `Step ${n} label`), { key: `p${n}`, label: `Step ${n} product`, type: "select" as const, options: opts, nullable: true }])];
  const lf: Field[] = [t("title", "Look title", { nullable: false }), { key: "description", label: "Description", type: "textarea", nullable: true }, { key: "position", label: "Position", type: "number" }, { key: "is_active", label: "Visible", type: "bool" },
    ...[1, 2, 3, 4, 5, 6].flatMap((n) => [{ key: `p${n}`, label: `Product ${n}`, type: "select" as const, options: opts, nullable: true }, t(`n${n}`, `Note ${n}`)])];
  const routines = data.routines.map((r: any) => r);
  return (<>
    <Records title="Curated routines" rows={routines} base="routines" onChange={reload} label={(r) => <>{r.name} {!r.is_active && <Pill s="draft" />}</>} fields={rf} newDefaults={{ is_active: true, complexity: 3 }}
      beforeSave={(d) => { const steps = [1, 2, 3, 4, 5, 6].filter((n) => d[`p${n}`]).map((n) => ({ label: d[`l${n}`] || `Step ${n}`, product_id: d[`p${n}`] })); const o: any = {}; for (const k of ["name", "description", "skin_types", "complexity", "position", "is_active"]) o[k] = d[k]; return { ...o, steps }; }} />
    <Records title="Shop the look" rows={data.looks} base="looks" onChange={reload} label={(r) => <>{r.title} {!r.is_active && <Pill s="draft" />}</>} fields={lf} newDefaults={{ is_active: true }}
      beforeSave={(d) => { const items = [1, 2, 3, 4, 5, 6].filter((n) => d[`p${n}`]).map((n) => ({ product_id: d[`p${n}`], note: d[`n${n}`] ?? null })); const o: any = {}; for (const k of ["title", "description", "position", "is_active"]) o[k] = d[k]; return { ...o, items }; }} />
    <p className="small muted">Saving a routine or look rewrites its steps from the selected products. Existing steps aren’t pre-filled in the edit form — re-select them when editing.</p>
  </>);
}
