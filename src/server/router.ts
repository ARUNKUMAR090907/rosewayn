import { api, errorResponse, type ApiCtx } from "@/lib/http";
import type { ZodType } from "zod";
import type { Permission } from "@/lib/rbac";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Opts<B> = {
  staff?: Permission | true; pendingMfaOk?: boolean; customer?: "required" | "optional"; body?: ZodType<B>;
  rate?: { key: string; limit: number; windowSec: number }; maxBodyBytes?: number;
  /** Only for the admin sign-in endpoint, which by definition has no session yet. Listed explicitly in tests. */
  anonymousAdmin?: true;
};
type Entry = { method: Method; pattern: string; re: RegExp; keys: string[]; fn: ReturnType<typeof api>; staff?: Permission | true; anonymousAdmin?: boolean };

const table: Entry[] = [];

/**
 * Register an API route. SECURITY: any route under /admin MUST declare a staff permission (or `staff: true` for
 * permission-free staff endpoints such as "who am I"). Registration throws at startup otherwise, so an
 * unprotected admin route cannot ship by accident.
 */
export function route<B = any>(method: Method, pattern: string, opts: Opts<B>, handler: (c: ApiCtx<B>) => Promise<unknown>) {
  if (pattern.startsWith("/admin") && !opts.staff && !opts.anonymousAdmin) throw new Error(`Admin route ${method} ${pattern} must declare a permission`);
  const keys: string[] = [];
  const re = new RegExp("^" + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "/?$");
  table.push({ method, pattern, re, keys, fn: api(opts as any, handler as any), staff: opts.staff, anonymousAdmin: opts.anonymousAdmin });
}

export const listRoutes = () => table.map((t) => ({ method: t.method, pattern: t.pattern, staff: t.staff, anonymousAdmin: !!t.anonymousAdmin }));

let loaded = false;
async function load() {
  if (loaded) return;
  await import("./routes/auth");
  await import("./routes/store");
  await import("./routes/account");
  await import("./routes/admin");
  await import("./routes/admin2");
  loaded = true;
}
export async function loadRoutes() { await load(); return listRoutes(); }

export async function dispatch(req: Request, segments: string[]): Promise<Response> {
  try {
    await load();
    const path = "/" + segments.map(encodeURIComponent).join("/");
    const method = req.method.toUpperCase();
    let pathMatched = false;
    for (const t of table) {
      const m = t.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (t.method !== method) continue;
      const params: Record<string, string> = {};
      t.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return await t.fn(req, { params });
    }
    return new Response(JSON.stringify({ error: { code: pathMatched ? "method_not_allowed" : "not_found", message: pathMatched ? "Method not allowed." : "Not found." } }), { status: pathMatched ? 405 : 404, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (e) { return errorResponse(e, "dispatch"); }
}
