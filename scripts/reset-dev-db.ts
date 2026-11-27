/** DEV ONLY: drops every table and re-applies migrations. Refuses in production or when DATABASE_URL isn't local. */
import { loadEnv } from "./_env";
loadEnv();
import { closePool, db, migrate } from "../src/lib/db";
import { env } from "../src/lib/env";
async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (env().isProd || !/(localhost|127\.0\.0\.1|::1)/.test(url)) { console.error("Refusing: only allowed for APP_ENV=development with a localhost DATABASE_URL."); process.exit(1); }
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  console.log("Schema dropped."); const a = await migrate(); console.log(`Applied: ${a.join(", ")}`);
  await closePool();
}
main().catch(async (e) => { console.error(e.message ?? e); await closePool().catch(() => {}); process.exit(1); });
