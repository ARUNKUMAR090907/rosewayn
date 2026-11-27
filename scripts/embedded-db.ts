/**
 * Starts a throw-away local PostgreSQL (no Docker needed) and prints the DATABASE_URL to use.
 * Data lives in ./.embedded-pg and survives restarts. Cannot run as root (PostgreSQL refuses).
 */
import fs from "node:fs";
import path from "node:path";
async function main() {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const dir = path.resolve(".embedded-pg"); const fresh = !fs.existsSync(path.join(dir, "PG_VERSION"));
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: "cosmetics", password: "cosmetics", port: 5432, persistent: true });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) { await pg.createDatabase("cosmetics"); await pg.createDatabase("cosmetics_test"); }
  console.log("\nEmbedded PostgreSQL running on 127.0.0.1:5432\n  DATABASE_URL=postgres://cosmetics:cosmetics@127.0.0.1:5432/cosmetics\n  TEST_DATABASE_URL=postgres://cosmetics:cosmetics@127.0.0.1:5432/cosmetics_test\nPress Ctrl+C to stop.");
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  await new Promise(() => {});
}
main().catch((e) => { console.error(e); process.exit(1); });
