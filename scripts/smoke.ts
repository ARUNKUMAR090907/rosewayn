// Smoke test against a RUNNING server: npm run smoke  (BASE_URL defaults to http://localhost:3000)
const base = process.env.BASE_URL ?? "http://localhost:3000";
const checks: [string, string, (r: Response, b: string) => boolean][] = [
  ["home page", "/", (r) => r.status === 200],
  ["shop", "/shop", (r) => r.status === 200],
  ["cart", "/cart", (r) => r.status === 200],
  ["robots", "/robots.txt", (r) => r.status === 200],
  ["sitemap", "/sitemap.xml", (r) => r.status === 200],
  ["api home", "/api/home", (r, b) => r.status === 200 && b.includes("{")],
  ["products api", "/api/products", (r) => r.status === 200],
  ["admin api needs auth", "/api/admin/orders", (r) => r.status === 401 || r.status === 403],
  ["security headers", "/", (r) => !!r.headers.get("content-security-policy") && r.headers.get("x-content-type-options") === "nosniff"],
];
(async () => {
  let bad = 0;
  for (const [name, path, ok] of checks) {
    try { const r = await fetch(base + path); const b = await r.text(); const pass = ok(r, b); if (!pass) bad++; console.log(pass ? "PASS" : "FAIL", name, r.status); }
    catch (e: any) { bad++; console.log("FAIL", name, e.message); }
  }
  process.exit(bad ? 1 : 0);
})();
