import crypto from "node:crypto";
import { promisify } from "node:util";
import { env } from "./env";

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, keylen: number, opts: crypto.ScryptOptions) => Promise<Buffer>;

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
export const sha256Hex = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const timingSafeEq = (a: string, b: string) => {
  const A = Buffer.from(a);
  const B = Buffer.from(b);
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};

// ── Passwords: scrypt, parameters embedded in the hash so they can be raised later ──
export async function hashPassword(password: string): Promise<string> {
  const N = env().scryptN, r = 8, p = 1;
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, { N, r, p, maxmem: 256 * N * r });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) {
    await hashPassword(password); // equalise timing for unknown accounts
    return false;
  }
  const [alg, N, r, p, saltB, keyB] = stored.split("$");
  if (alg !== "scrypt") return false;
  const salt = Buffer.from(saltB, "base64url");
  const expected = Buffer.from(keyB, "base64url");
  const key = await scrypt(password, salt, expected.length, { N: +N, r: +r, p: +p, maxmem: 256 * +N * +r });
  return crypto.timingSafeEqual(key, expected);
}
export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.length > 200) return "Password is too long.";
  if (/^(.)\1+$/.test(password)) return "Password is too repetitive.";
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 3 && password.length < 16) return "Mix upper/lower case, numbers and symbols, or use 16+ characters.";
  const local = email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && password.toLowerCase().includes(local)) return "Password must not contain your email name.";
  if (/^(password|123456|qwerty|letmein)/i.test(password)) return "That password is too common.";
  return null;
}

// ── Secrets at rest (MFA seeds): AES-256-GCM with a key derived from APP_SECRET ──
function key(label: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", env().appSecret, "maison-beauty", label, 32));
}
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key("secrets-v1"), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
export function decryptSecret(blob: string): string {
  const [v, iv, tag, ct] = blob.split(".");
  if (v !== "v1") throw new Error("unknown secret format");
  const d = crypto.createDecipheriv("aes-256-gcm", key("secrets-v1"), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

/** Signed, expiring token for links such as unsubscribe (not stored). */
export function signToken(payload: Record<string, unknown>, ttlSec: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString("base64url");
  const sig = crypto.createHmac("sha256", key("tokens-v1")).update(body).digest("base64url");
  return `${body}.${sig}`;
}
export function verifySignedToken<T = any>(token: string): T | null {
  const [body, sig] = (token || "").split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", key("tokens-v1")).update(body).digest("base64url");
  if (!timingSafeEq(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof data.exp !== "number" || data.exp < Date.now() / 1000) return null;
    return data as T;
  } catch {
    return null;
  }
}

// ── TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ─────────────────
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
export function totpAt(secretB32: string, timeMs: number, step = 30, digits = 6): string {
  const counter = Math.floor(timeMs / 1000 / step);
  return hotp(base32Decode(secretB32), counter, digits);
}
function hotp(secret: Buffer, counter: number, digits: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", secret).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(code % 10 ** digits).padStart(digits, "0");
}
/** Returns the accepted time-step (for replay protection) or null. Allows ±1 step of clock drift. */
export function verifyTotp(secretB32: string, code: string, nowMs = Date.now(), lastStep?: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const cur = Math.floor(nowMs / 1000 / 30);
  for (const delta of [0, -1, 1]) {
    const step = cur + delta;
    if (lastStep != null && step <= lastStep) continue;
    if (timingSafeEq(hotp(base32Decode(secretB32), step, 6), code)) return step;
  }
  return null;
}
export function newRecoveryCodes(n = 8): { plain: string[]; hashes: string[] } {
  const plain = Array.from({ length: n }, () => {
    const raw = crypto.randomBytes(5).toString("hex");
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  return { plain, hashes: plain.map((c) => sha256Hex(c)) };
}
