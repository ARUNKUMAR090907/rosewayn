import { ZodError, type ZodType } from "zod";
import { AppError } from "./errors";
import { env } from "./env";
import { assertSameOrigin, clientIp, requireStaff, optionalCustomer, requireCustomer, type StaffCtx } from "@/server/guards";
import type { Permission } from "./rbac";
import type { ResolvedSession } from "./session";
import { rateLimit } from "./rate-limit";

export type ApiCtx<B = any> = {
  req: Request;
  ip: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: B;
  staff: StaffCtx;
  customer: ResolvedSession | null;
  /** Set-Cookie headers to attach to the response. */
  cookies: string[];
};

type Opts<B> = {
  staff?: Permission | true;       // require an authenticated, MFA-verified staff user (optionally with a permission)
  pendingMfaOk?: boolean;          // MFA/enrolment endpoints only
  customer?: "required" | "optional";
  body?: ZodType<B>;
  rate?: { key: string; limit: number; windowSec: number };  // key gets ":ip" appended
  maxBodyBytes?: number;
};

export const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export function errorResponse(err: unknown, route = "?"): Response {
  if (err instanceof AppError) return json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
  if (err instanceof ZodError) {
    return json({ error: { code: "invalid_input", message: "Some fields are invalid.", details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) } }, 400);
  }
  const e = err as any;
  // Database constraint failures we map to clear client errors rather than 500s.
  if (e?.code === "23514" || e?.code === "23503") return json({ error: { code: "constraint_violation", message: "That change is not allowed by the data rules." } }, 409);
  reportError(err, route);
  return json({ error: { code: "internal", message: "Something went wrong on our side. Please try again." } }, 500);
}

export function reportError(err: unknown, route: string) {
  const e = err as Error;
  console.error(`[error] ${route}:`, e?.stack || e);
  const url = env().errorWebhook;
  if (url) {
    // Fire-and-forget; never include request bodies, cookies or secrets.
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: e?.message, stack: e?.stack, route, at: new Date().toISOString() }) }).catch(() => {});
  }
}

export function api<B = any>(opts: Opts<B>, handler: (c: ApiCtx<B>) => Promise<unknown>) {
  return async (req: Request, routeCtx?: { params?: Promise<Record<string, string>> | Record<string, string> }): Promise<Response> => {
    const route = `${req.method} ${new URL(req.url).pathname}`;
    try {
      assertSameOrigin(req);
      const ip = clientIp(req);
      if (opts.rate) await rateLimit(`${opts.rate.key}:${ip}`, opts.rate.limit, opts.rate.windowSec);
      const params = (await routeCtx?.params) ?? {};
      const url = new URL(req.url);

      let staff: StaffCtx | undefined;
      if (opts.staff) staff = await requireStaff(req, opts.staff === true ? undefined : opts.staff, { allowPendingMfa: opts.pendingMfaOk });
      let customer: ResolvedSession | null = null;
      if (opts.customer === "required") customer = await requireCustomer(req);
      else if (opts.customer === "optional") customer = await optionalCustomer(req);

      let body: any = undefined;
      if (opts.body) {
        const max = opts.maxBodyBytes ?? 256 * 1024;
        const len = Number(req.headers.get("content-length") || 0);
        if (len > max) throw new AppError("payload_too_large", "Request is too large.", 413);
        const text = await req.text();
        if (text.length > max) throw new AppError("payload_too_large", "Request is too large.", 413);
        let raw: unknown;
        try { raw = text ? JSON.parse(text) : {}; } catch { throw new AppError("bad_json", "Request body must be valid JSON.", 400); }
        body = opts.body.parse(raw);
      }

      const ctx: ApiCtx<B> = { req, ip, params, query: url.searchParams, body, staff: staff as StaffCtx, customer, cookies: [] };
      const out = await handler(ctx);
      if (out instanceof Response) {
        for (const c of ctx.cookies) out.headers.append("set-cookie", c);
        return out;
      }
      const res = json(out ?? { ok: true });
      for (const c of ctx.cookies) res.headers.append("set-cookie", c);
      return res;
    } catch (err) {
      return errorResponse(err, route);
    }
  };
}
