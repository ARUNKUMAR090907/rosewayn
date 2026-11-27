"use client";
export class ApiError extends Error { constructor(public code: string, message: string, public status: number, public details?: any) { super(message); } }

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch("/api" + path, { method, headers: body !== undefined ? { "content-type": "application/json" } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data?.error?.code ?? "error", data?.error?.message ?? "Something went wrong. Please try again.", res.status, data?.error?.details);
  return data as T;
}
export const get = <T = any>(p: string) => call<T>("GET", p);
export const post = <T = any>(p: string, b?: unknown) => call<T>("POST", p, b ?? {});
export const put = <T = any>(p: string, b?: unknown) => call<T>("PUT", p, b ?? {});
export const patch = <T = any>(p: string, b?: unknown) => call<T>("PATCH", p, b ?? {});
export const del = <T = any>(p: string, b?: unknown) => call<T>("DELETE", p, b);
export async function upload<T = any>(path: string, form: FormData): Promise<T> {
  const res = await fetch("/api" + path, { method: "POST", body: form, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data?.error?.code ?? "error", data?.error?.message ?? "Upload failed.", res.status);
  return data as T;
}
export const fieldErrors = (e: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (e instanceof ApiError && Array.isArray(e.details)) for (const d of e.details) out[d.path] = d.message;
  return out;
};
export const inr = (paise: number) => {
  const neg = paise < 0; const p = Math.abs(Math.round(paise)); const r = Math.floor(p / 100), f = p % 100;
  let s = String(r); if (s.length > 3) { const l = s.slice(-3); s = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + l; }
  return `${neg ? "-" : ""}₹${s}${f ? "." + String(f).padStart(2, "0") : ""}`;
};
