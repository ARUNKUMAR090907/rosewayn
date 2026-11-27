import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import type { OutputInfo } from "sharp";
import { db, withTx, one, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { audit, type Actor } from "@/lib/audit";
import { AppError, badRequest, conflict, notFound } from "@/lib/errors";
import { getStorageProvider, sniff, type SniffedMime, validateImageUpload, validateVideoUpload, validateEvidenceUpload, validateStorageKey } from "./storage/index";

export { sniff };
export type Sniffed = SniffedMime;

export const KEY_RE = /^[a-f0-9]{32}(\.[a-z0-9]{2,5})?$/;
export const IMAGE_WIDTHS = [320, 480, 640, 800, 1200, 1600, 2000] as const;

function driverCheck() {
  const driver = env().mediaDriver;
  if (!["local", "s3", "r2"].includes(driver)) {
    throw new AppError("storage_unavailable", `Storage driver ${driver} is not supported. Use local, s3, or r2.`, 501);
  }
}

const mediaPath = (key: string) => {
  validateStorageKey(key);
  return path.join(env().mediaDir, key);
};

const privatePath = (key: string) => {
  validateStorageKey(key);
  return path.join(env().privateDir, key);
};

const newKey = (ext: string) => crypto.randomBytes(16).toString("hex") + ext;
const ensureDir = (d: string) => fs.mkdirSync(d, { recursive: true });

type MediaMeta = { alt?: string; source?: string; license?: string; isPlaceholder?: boolean; originalName?: string };

export async function saveImage(d: Db, actor: Actor, buf: Buffer, meta: MediaMeta) {
  driverCheck();
  validateImageUpload(buf);

  let out: { data: Buffer; info: OutputInfo };
  try {
    out = await sharp(buf, { limitInputPixels: 40_000_000, failOn: "error" })
      .rotate()
      .resize({ width: 2000, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw badRequest("That image could not be read. Try exporting it again as JPEG or PNG.");
  }

  const key = newKey(".webp");
  const provider = getStorageProvider();

  // Always keep a local copy for fastest cache/streaming and fallback
  ensureDir(env().mediaDir);
  try {
    fs.writeFileSync(mediaPath(key), out.data, { mode: 0o640 });
  } catch {}

  // Upload to persistent object storage (if S3/R2)
  if (provider.name !== "local") {
    await provider.upload(key, out.data, "image/webp", false);
  }

  const r = await d.query(
    `INSERT INTO media(kind, storage_key, mime, bytes, width, height, alt_text, original_name, source, license, is_placeholder, created_by)
     VALUES ('image',$1,'image/webp',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      key,
      out.data.length,
      out.info.width,
      out.info.height,
      (meta.alt ?? "").slice(0, 300),
      (meta.originalName ?? "").replace(/[^\w.\- ]/g, "").slice(0, 120),
      meta.source?.slice(0, 300) ?? null,
      meta.license?.slice(0, 300) ?? null,
      !!meta.isPlaceholder,
      actor.id,
    ],
  );

  await audit(d, actor, "media.upload", { type: "media", id: r.rows[0].id }, { kind: "image", bytes: out.data.length, source: meta.source, license: meta.license });
  return { id: r.rows[0].id as string };
}

export async function saveVideo(d: Db, actor: Actor, buf: Buffer, meta: MediaMeta) {
  driverCheck();
  const kind = validateVideoUpload(buf);

  const ext = kind === "mp4" ? ".mp4" : ".webm";
  const mime = kind === "mp4" ? "video/mp4" : "video/webm";
  const key = newKey(ext);
  const provider = getStorageProvider();

  ensureDir(env().mediaDir);
  try {
    fs.writeFileSync(mediaPath(key), buf, { mode: 0o640 });
  } catch {}

  if (provider.name !== "local") {
    await provider.upload(key, buf, mime, false);
  }

  const r = await d.query(
    `INSERT INTO media(kind, storage_key, mime, bytes, alt_text, original_name, source, license, is_placeholder, created_by)
     VALUES ('video',$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [
      key,
      mime,
      buf.length,
      (meta.alt ?? "").slice(0, 300),
      (meta.originalName ?? "").replace(/[^\w.\- ]/g, "").slice(0, 120),
      meta.source?.slice(0, 300) ?? null,
      meta.license?.slice(0, 300) ?? null,
      !!meta.isPlaceholder,
      actor.id,
    ],
  );

  await audit(d, actor, "media.upload", { type: "media", id: r.rows[0].id }, { kind: "video", bytes: buf.length, source: meta.source, license: meta.license });
  return { id: r.rows[0].id as string };
}

export async function updateMediaMeta(d: Db, actor: Actor, id: string, m: { alt_text?: string; focal_x?: number; focal_y?: number; source?: string | null; license?: string | null; is_placeholder?: boolean }) {
  const cur = await one(d, "SELECT * FROM media WHERE id = $1 AND deleted_at IS NULL", [id]);
  if (!cur) throw notFound("Media not found.");
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  await d.query(
    "UPDATE media SET alt_text=$2, focal_x=$3, focal_y=$4, source=$5, license=$6, is_placeholder=$7 WHERE id=$1",
    [
      id,
      (m.alt_text ?? cur.alt_text).slice(0, 300),
      clamp(m.focal_x ?? cur.focal_x),
      clamp(m.focal_y ?? cur.focal_y),
      m.source === undefined ? cur.source : m.source,
      m.license === undefined ? cur.license : m.license,
      m.is_placeholder ?? cur.is_placeholder,
    ],
  );
  await audit(d, actor, "media.update", { type: "media", id }, { fields: Object.keys(m) });
}

export async function replaceImage(d: Db, actor: Actor, id: string, buf: Buffer) {
  const cur = await one(d, "SELECT * FROM media WHERE id = $1 AND kind = 'image' AND deleted_at IS NULL", [id]);
  if (!cur) throw notFound("Image not found.");
  const fresh = await saveImage(d, actor, buf, { alt: cur.alt_text, source: cur.source, license: cur.license });
  const nm = await one(d, "SELECT * FROM media WHERE id = $1", [fresh.id]);
  await d.query("UPDATE media SET storage_key=$2, bytes=$3, width=$4, height=$5, mime=$6 WHERE id=$1", [id, nm.storage_key, nm.bytes, nm.width, nm.height, nm.mime]);
  await d.query("DELETE FROM media WHERE id = $1", [fresh.id]);
  purgeFiles(cur.storage_key);
  await audit(d, actor, "media.replace", { type: "media", id });
}

export async function replaceVideo(d: Db, actor: Actor, id: string, buf: Buffer) {
  const cur = await one(d, "SELECT * FROM media WHERE id = $1 AND kind = 'video' AND deleted_at IS NULL", [id]);
  if (!cur) throw notFound("Video not found.");
  const fresh = await saveVideo(d, actor, buf, { alt: cur.alt_text, source: cur.source, license: cur.license });
  const nm = await one(d, "SELECT * FROM media WHERE id = $1", [fresh.id]);
  await d.query("UPDATE media SET storage_key=$2, bytes=$3, mime=$4 WHERE id=$1", [id, nm.storage_key, nm.bytes, nm.mime]);
  await d.query("DELETE FROM media WHERE id = $1", [fresh.id]);
  purgeFiles(cur.storage_key);
  await audit(d, actor, "media.replace", { type: "media", id });
}

function purgeFiles(key: string) {
  try {
    const provider = getStorageProvider();
    provider.delete(key, false).catch(() => {});
  } catch {}

  try {
    fs.rmSync(mediaPath(key), { force: true });
  } catch {}

  try {
    const cache = path.join(env().mediaDir, "cache");
    if (fs.existsSync(cache)) {
      for (const f of fs.readdirSync(cache)) {
        if (f.startsWith(key.replace(/\..*$/, "") + "-")) {
          fs.rmSync(path.join(cache, f), { force: true });
        }
      }
    }
  } catch {}
}

export async function deleteMedia(d: Db, actor: Actor, id: string) {
  const cur = await one(d, "SELECT * FROM media WHERE id = $1 AND deleted_at IS NULL", [id]);
  if (!cur) throw notFound("Media not found.");
  const used = await one(d, `SELECT (SELECT count(*) FROM settings WHERE value::text LIKE '%' || $1 || '%')::int AS s`, [id]);
  if (used?.s > 0) throw conflict("This file is used by site settings (e.g. the homepage hero). Replace it there first.", "media_in_use");

  await d.query("DELETE FROM product_media WHERE media_id = $1", [id]);
  await d.query("UPDATE products SET video_media_id = NULL WHERE video_media_id = $1", [id]);
  await d.query("UPDATE categories SET image_media_id = NULL WHERE image_media_id = $1", [id]);
  await d.query("UPDATE looks SET media_id = NULL WHERE media_id = $1", [id]);
  await d.query("UPDATE media SET deleted_at = now() WHERE id = $1", [id]);

  purgeFiles(cur.storage_key);
  await audit(d, actor, "media.delete", { type: "media", id });
}

export async function attachProductMedia(d: Db, actor: Actor, productId: string, mediaId: string, variantId?: string | null) {
  if (!(await one(d, "SELECT 1 FROM media WHERE id = $1 AND deleted_at IS NULL", [mediaId]))) throw notFound("Media not found.");
  const pos = (await d.query("SELECT COALESCE(max(position),-1)+1 AS p FROM product_media WHERE product_id = $1", [productId])).rows[0].p;
  await d.query("INSERT INTO product_media(product_id, media_id, variant_id, position) VALUES ($1,$2,$3,$4) ON CONFLICT (product_id, media_id) DO UPDATE SET variant_id = EXCLUDED.variant_id", [productId, mediaId, variantId ?? null, pos]);
  await audit(d, actor, "product.media.attach", { type: "product", id: productId }, { mediaId, variantId });
}

export async function detachProductMedia(d: Db, actor: Actor, productId: string, mediaId: string) {
  await d.query("DELETE FROM product_media WHERE product_id = $1 AND media_id = $2", [productId, mediaId]);
  await audit(d, actor, "product.media.detach", { type: "product", id: productId }, { mediaId });
}

export async function reorderProductMedia(d: Db, actor: Actor, productId: string, orderedMediaIds: string[]) {
  for (let i = 0; i < orderedMediaIds.length; i++) await d.query("UPDATE product_media SET position = $3 WHERE product_id = $1 AND media_id = $2", [productId, orderedMediaIds[i], i]);
  await audit(d, actor, "product.media.reorder", { type: "product", id: productId });
}

export async function listMedia(d: Db = db, limit = 200) {
  return (await d.query("SELECT id, kind, mime, bytes, width, height, alt_text, focal_x, focal_y, source, license, is_placeholder, created_at FROM media WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT $1", [limit])).rows;
}

// ── Serving ────────────────────────────────────────────────
export async function readMediaFile(id: string, width?: number): Promise<{ data: Buffer | null; filePath?: string; mime: string; bytes: number; placeholder: boolean } | null> {
  const m = await one(db, "SELECT * FROM media WHERE id = $1 AND deleted_at IS NULL", [id]);
  if (!m) return null;

  let file = mediaPath(m.storage_key);

  // If local file is not present on disk (e.g. after cloud redeployment), fetch from persistent object storage
  if (!fs.existsSync(file)) {
    const provider = getStorageProvider();
    const downloaded = await provider.download(m.storage_key, false);
    if (downloaded) {
      ensureDir(env().mediaDir);
      try {
        fs.writeFileSync(file, downloaded.data, { mode: 0o640 });
      } catch {}
    } else {
      return null;
    }
  }

  if (m.kind === "video" || !width) {
    return { data: null, filePath: file, mime: m.mime, bytes: fs.statSync(file).size, placeholder: m.is_placeholder };
  }

  const w = IMAGE_WIDTHS.find((x) => x >= width) ?? IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1];
  const cacheDir = path.join(env().mediaDir, "cache");
  const cached = path.join(cacheDir, `${m.storage_key.replace(/\..*$/, "")}-${w}.webp`);

  if (!fs.existsSync(cached)) {
    ensureDir(cacheDir);
    const buf = await sharp(file).resize({ width: w, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    fs.writeFileSync(cached, buf);
  }

  return { data: null, filePath: cached, mime: "image/webp", bytes: fs.statSync(cached).size, placeholder: m.is_placeholder };
}

// ── Private payment evidence ───────────────────────────────
export async function saveEvidence(d: Db, orderId: string, buf: Buffer) {
  driverCheck();
  validateEvidenceUpload(buf);

  const count = (await d.query("SELECT count(*)::int AS n FROM payment_evidence WHERE order_id = $1", [orderId])).rows[0].n;
  if (count >= 5) throw conflict("You've reached the upload limit for this order. Contact the store if you need to send more.", "too_many_files");

  const kind = sniff(buf);
  let data = buf, mime = "application/pdf", ext = ".pdf";
  if (kind !== "pdf") {
    try {
      data = await sharp(buf, { limitInputPixels: 40_000_000 }).rotate().resize({ width: 2000, withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    } catch {
      throw badRequest("That image could not be read.");
    }
    mime = "image/webp";
    ext = ".webp";
  }

  const key = newKey(ext);
  const provider = getStorageProvider();

  ensureDir(env().privateDir);
  try {
    fs.writeFileSync(privatePath(key), data, { mode: 0o600 });
  } catch {}

  if (provider.name !== "local") {
    await provider.upload(key, data, mime, true);
  }

  const r = await d.query("INSERT INTO payment_evidence(order_id, storage_key, mime, bytes) VALUES ($1,$2,$3,$4) RETURNING id", [orderId, key, mime, data.length]);
  return { id: r.rows[0].id as string };
}

export async function readEvidence(id: string) {
  const e = await one(db, "SELECT * FROM payment_evidence WHERE id = $1", [id]);
  if (!e) return null;

  const file = privatePath(e.storage_key);
  if (fs.existsSync(file)) {
    return { data: fs.readFileSync(file), mime: e.mime as string, orderId: e.order_id as string };
  }

  // If local file is missing, fetch from private persistent object storage
  const provider = getStorageProvider();
  const downloaded = await provider.download(e.storage_key, true);
  if (downloaded) {
    return { data: downloaded.data, mime: e.mime as string, orderId: e.order_id as string };
  }

  return null;
}

export async function purgeEvidenceForOrder(d: Db, orderId: string) {
  const rows = (await d.query("DELETE FROM payment_evidence WHERE order_id = $1 RETURNING storage_key", [orderId])).rows;
  const provider = getStorageProvider();

  for (const r of rows) {
    try {
      fs.rmSync(privatePath(r.storage_key), { force: true });
    } catch {}
    try {
      await provider.delete(r.storage_key, true);
    } catch {}
  }
  return rows.length;
}

export { withTx };
