import { AppError, badRequest } from "@/lib/errors";
import { env } from "@/lib/env";

export const KEY_RE = /^[a-f0-9]{32}(\.[a-z0-9]{2,5})?$/;

export type SniffedMime = "jpeg" | "png" | "webp" | "avif" | "mp4" | "webm" | "pdf" | null;

export function sniff(buf: Buffer): SniffedMime {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  // WebP: RIFF .... WEBP
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  // AVIF or MP4: ftyp box
  if (buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("ascii");
    return brand === "avif" || brand === "avis" ? "avif" : "mp4";
  }
  // WebM: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "webm";
  // PDF: %PDF-
  if (buf.subarray(0, 5).toString("ascii") === "%PDF-") return "pdf";
  return null;
}

export function validateImageUpload(buf: Buffer) {
  const max = env().maxImageBytes;
  if (buf.length > max) {
    throw new AppError("too_large", `Images can be up to ${Math.round(max / 1048576)} MB.`, 413);
  }
  const kind = sniff(buf);
  if (!kind || !["jpeg", "png", "webp", "avif"].includes(kind)) {
    throw badRequest("Upload a valid JPEG, PNG or WebP image.");
  }
  return kind;
}

export function validateVideoUpload(buf: Buffer) {
  const max = env().maxVideoBytes;
  if (buf.length > max) {
    throw new AppError("too_large", `Videos can be up to ${Math.round(max / 1048576)} MB.`, 413);
  }
  const kind = sniff(buf);
  if (kind !== "mp4" && kind !== "webm") {
    throw badRequest("Upload an MP4 (H.264) or WebM video.");
  }
  return kind;
}

export function validateEvidenceUpload(buf: Buffer) {
  const max = env().maxEvidenceBytes;
  if (buf.length > max) {
    throw new AppError("too_large", `Files can be up to ${Math.round(max / 1048576)} MB.`, 413);
  }
  const kind = sniff(buf);
  if (!kind || !["jpeg", "png", "webp", "pdf"].includes(kind)) {
    throw badRequest("Upload a JPEG, PNG, WebP or PDF file.");
  }
  return kind;
}

export function validateStorageKey(key: string): string {
  if (!KEY_RE.test(key) || key.includes("..") || key.includes("/") || key.includes("\\")) {
    throw badRequest("Invalid storage key format.");
  }
  return key;
}
