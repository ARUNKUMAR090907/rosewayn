"use client";
import Link from "next/link";
import { useState } from "react";
import { del, inr, patch, post, put } from "../api";
import { Busy, Confirm, Field, Msg, Pill, RecordForm, Section, useLoad, when } from "./Kit";
import MediaPicker from "./MediaPicker";

export function ProductList() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [showCats, setShowCats] = useState(false);
  const { data, err, reload } = useLoad<any>(`/admin/products?q=${encodeURIComponent(q)}&status=${status}`);
  const cats = useLoad<any>("/admin/categories");
  const [catMsg, setCatMsg] = useState<{ k: "ok" | "error"; t: string } | null>(null);

  return (
    <div>
      <div className="row between wrapflex">
        <h1>Products</h1>
        <div className="row">
          <button type="button" className="btn ghost" onClick={() => setShowCats((v) => !v)}>
            {showCats ? "Hide categories" : "Manage categories"}
          </button>
          <Link className="btn" href="/admin/products/new">New product</Link>
        </div>
      </div>

      {showCats && cats.data && (
        <Section title="Categories">
          <Msg m={catMsg} />
          <div style={{ marginBottom: 14 }}>
            {cats.data.categories.map((c: any) => (
              <div key={c.id} className="row between wrapflex small" style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
                <span><strong>{c.name}</strong> <span className="muted">({c.slug})</span> {c.is_active ? <Pill s="active" /> : <Pill s="draft" />}</span>
                <Confirm
                  label="Delete"
                  onConfirm={async () => {
                    try {
                      await del(`/admin/categories/${c.id}`);
                      setCatMsg({ k: "ok", t: "Category deleted." });
                      cats.reload();
                    } catch (e: any) {
                      setCatMsg({ k: "error", t: e.message });
                    }
                  }}
                />
              </div>
            ))}
          </div>
          <RecordForm
            fields={[
              T("name", "Category name", { required: true, nullable: false }),
              T("slug", "Slug (optional)"),
              T("description", "Description"),
              { key: "sort_order", label: "Sort order", type: "number" },
              { key: "is_active", label: "Active", type: "bool" },
            ]}
            value={{ sort_order: 0, is_active: true }}
            saveLabel="Add category"
            onSave={async (d) => {
              await post("/admin/categories", d);
              setCatMsg({ k: "ok", t: "Category created." });
              cats.reload();
            }}
          />
        </Section>
      )}

      <div className="row wrapflex" style={{ marginBottom: 12 }}>
        <label className="sr-only" htmlFor="pq">Search</label>
        <input id="pq" type="search" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
        <label className="sr-only" htmlFor="ps">Status</label>
        <select id="ps" value={status} onChange={(e) => setStatus(e.target.value)} style={{ maxWidth: 180 }}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
        </select>
      </div>
      {!data ? <Busy err={err} /> : data.products.length === 0 ? <div className="card empty muted">No products yet. <Link href="/admin/products/new">Create the first one.</Link></div> : (
        <div className="tablewrap"><table><thead><tr><th>Name</th><th>Status</th><th>Category</th><th>Variants</th><th>Available</th><th>From</th><th>Updated</th></tr></thead><tbody>
          {data.products.map((p: any) => <tr key={p.id}><td><Link href={`/admin/products/${p.id}`}><strong>{p.name}</strong></Link>{p.is_dev_sample && <span className="pill info" style={{ marginLeft: 6 }}>dev sample</span>}</td><td><Pill s={p.status} /></td><td>{p.category_name ?? "—"}</td><td>{p.variant_count}</td><td>{p.available_units}</td><td>{p.min_price != null ? inr(p.min_price) : "—"}</td><td>{when(p.updated_at)}</td></tr>)}</tbody></table></div>)}
      <span hidden onClick={reload} />
    </div>
  );
}

const T = (key: string, label: string, extra: Partial<Field> = {}): Field => ({ key, label, type: "text", nullable: true, ...extra });
export const productFields = (cats: { value: string; label: string }[]): Field[] => [
  T("name", "Name", { required: true, nullable: false }), T("slug", "URL slug", { hint: "Leave blank to generate from the name." }), T("brand", "Brand"),
  { key: "category_id", label: "Category", type: "select", options: cats, nullable: true }, T("product_type", "Product type", { hint: "e.g. lipstick, serum, cleanser" }),
  { key: "status", label: "Status", type: "select", nullable: false, hint: "New products start as drafts. Add at least one variant with a price, then set Active.", options: [{ value: "draft", label: "Draft (hidden)" }, { value: "active", label: "Active (visible)" }, { value: "archived", label: "Archived (hidden, history kept)" }] },
  { key: "short_description", label: "Short description", type: "textarea", nullable: true }, { key: "description", label: "Description", type: "textarea", nullable: true },
  { key: "skin_types", label: "Skin types", type: "list", hint: "dry, oily, combination, normal, sensitive" }, { key: "finishes", label: "Finishes", type: "list" }, { key: "tags", label: "Tags", type: "list" },
  { key: "ingredients_text", label: "Ingredients (INCI)", type: "textarea", nullable: true }, { key: "usage_instructions", label: "How to use", type: "textarea", nullable: true }, { key: "warnings", label: "Warnings & precautions", type: "textarea", nullable: true },
  T("net_quantity_text", "Net quantity", { hint: "As printed on the pack, e.g. 30 ml" }), T("country_of_origin", "Country of origin"), T("shelf_life_text", "Shelf life / PAO"),
  T("manufacturer_name", "Manufacturer"), T("manufacturer_address", "Manufacturer address"), T("importer_name", "Importer (if imported)"), T("importer_address", "Importer address"),
  T("hsn_code", "HSN code"), { key: "gst_rate_bps", label: "GST rate (basis points)", type: "number", nullable: true, hint: "1800 = 18%. Leave blank if prices include tax and you don't itemise." },
  { key: "manual_unavailable", label: "Mark unavailable (forces Sold Out)", type: "bool" }, { key: "is_sample", label: "This is a sample-size product", type: "bool" },
  { key: "sample_credit_paise", label: "Credit toward full size", type: "money", nullable: true },
  T("seo_title", "SEO title"), T("seo_description", "SEO description"),
];
const vFields: Field[] = [
  { key: "sku", label: "SKU", type: "text", required: true }, { key: "name", label: "Variant name", type: "text", required: true, hint: "e.g. 30 ml or Rosewood" }, T("size_text", "Size"),
  T("shade_name", "Shade name"), T("shade_family", "Shade depth", { hint: "fair, light, medium, tan, deep, rich" }), T("undertone", "Undertone", { hint: "cool, warm, neutral, olive" }), { key: "shade_hex", label: "Swatch colour", type: "hex", nullable: true }, T("finish", "Finish"),
  { key: "price_paise", label: "Price", type: "money", required: true }, { key: "compare_at_paise", label: "Compare-at (MRP) price", type: "money", nullable: true },
  { key: "low_stock_threshold", label: "Low-stock threshold", type: "number" }, T("batch_no", "Batch no. (only if supplied)"), { key: "expiry_date", label: "Expiry (only if supplied)", type: "date", nullable: true },
  { key: "is_active", label: "Active", type: "bool" }, { key: "manual_unavailable", label: "Mark unavailable", type: "bool" },
];

export function ProductEditor({ id }: { id: string | null }) {
  const { data: cats } = useLoad<any>("/admin/categories");
  const { data: p, err, reload } = useLoad<any>(id ? `/admin/products/${id}` : null);
  const [msg, setMsg] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  if (!cats || (id && !p)) return <Busy err={err} />;
  const catOpts = cats.categories.map((c: any) => ({ value: c.id, label: (c.parent_id ? "— " : "") + c.name }));
  const fields = productFields(catOpts);
  return (
    <div>
      <p className="small"><Link href="/admin/products">← Products</Link></p>
      <div className="row between wrapflex">
        <h1>{p ? p.name : "New product"}</h1>
        {p && (
          <div className="row">
            {p.status !== "archived" ? (
              <Confirm danger={false} label="Archive" onConfirm={async () => { await post(`/admin/products/${id}/archive`); reload(); }} />
            ) : (
              <button type="button" className="btn ghost sm" onClick={async () => { await patch(`/admin/products/${id}`, { status: "draft" }); reload(); }}>
                Restore to draft
              </button>
            )}
            <Link className="btn ghost sm" href={`/p/${p.slug}`} target="_blank">View on store ↗</Link>
          </div>
        )}
      </div>
      <Msg m={msg} />
      <Section title="Details"><RecordForm fields={fields} value={p ?? { status: "draft" }} saveLabel={id ? "Save changes" : "Create product"} onSave={async (d) => {
        if (id) { await patch(`/admin/products/${id}`, d); reload(); } else { const r = await post("/admin/products", d); window.location.href = `/admin/products/${r.id}`; }
      }} /></Section>
      {p && <>
        <Section title="Variants, prices & stock" right={<span className="small muted">Stock is changed from Inventory so every change has a reason.</span>}>
          {p.variants.map((v: any) => <VariantCard key={v.id} v={v} onChange={reload} />)}
          <h3 style={{ marginTop: 20 }}>Add a variant</h3>
          <RecordForm fields={[...vFields, { key: "initial_stock", label: "Opening stock", type: "number" }]} value={{ is_active: true, low_stock_threshold: 5, initial_stock: 0 }} saveLabel="Add variant" onSave={async (d) => { await post(`/admin/products/${id}/variants`, d); reload(); }} />
        </Section>
        <Section title="Images & video"><MediaPicker productId={id!} media={p.media} variants={p.variants} onChange={reload} /></Section>
        {p.status !== "archived" && <Section title="Danger zone"><p className="small muted">Products with order history can’t be deleted; archive them instead. Deleting an unsold product is permanent.</p>
          <Confirm label="Delete product" onConfirm={async () => { try { await del(`/admin/products/${id}`); window.location.href = "/admin/products"; } catch (e: any) { setMsg({ k: "error", t: e.message }); } }} /></Section>}
      </>}
    </div>
  );
}
function VariantCard({ v, onChange }: { v: any; onChange: () => void }) {
  const [open, setOpen] = useState(false); const [msg, setMsg] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  return (
    <div className="card" style={{ marginBottom: 10 }}>
      <div className="row between wrapflex"><div className="row">{v.shade_hex && <span className="swatch" style={{ background: v.shade_hex, width: 28, height: 28 }} aria-hidden />}<div><strong>{v.name}</strong> <span className="muted small">{v.sku}</span><div className="small muted">{inr(v.price_paise)} · on hand {v.on_hand} · reserved {v.reserved} · available {v.on_hand - v.reserved}{!v.is_active ? " · inactive" : ""}{v.manual_unavailable ? " · marked unavailable" : ""}</div></div></div>
        <div className="row"><button className="btn ghost sm" onClick={() => setOpen(!open)}>{open ? "Close" : "Edit"}</button></div></div>
      <Msg m={msg} />
      {open && <div style={{ marginTop: 12 }}><RecordForm fields={vFields} value={v} onSave={async (d) => { await patch(`/admin/variants/${v.id}`, d); onChange(); }} />
        <div style={{ marginTop: 10 }}><Confirm label="Delete variant" onConfirm={async () => { try { await del(`/admin/variants/${v.id}`); onChange(); } catch (e: any) { setMsg({ k: "error", t: e.message }); } }} /></div></div>}
    </div>);
}
void put;
