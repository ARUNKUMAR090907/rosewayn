import { loadEnv } from "./_env";
loadEnv();
import fs from "node:fs";
import path from "node:path";
import { closePool, db } from "../src/lib/db";

const REQUIRED_TABLES = [
  "schema_migrations",
  "users",
  "sessions",
  "categories",
  "products",
  "variants",
  "media",
  "product_media",
  "inventory_movements",
  "reservations",
  "carts",
  "cart_items",
  "orders",
  "order_items",
  "order_events",
  "order_notes",
  "payment_attempts",
  "payment_submissions",
  "payment_verifications",
  "verified_bank_transactions",
  "reconciliation_items",
  "shipments",
  "returns",
  "refunds",
  "coupons",
  "promotions",
  "bundles",
  "reviews",
  "wishlist_items",
  "routines",
  "loyalty_ledger",
  "referrals",
  "consent_records",
  "notification_jobs",
  "settings",
  "pages",
  "audit_logs",
  "admin_invitations",
  "email_otps",
];

const IMPORTANT_INDEXES = [
  "verified_bank_txn_ref_uq",
  "products_category_status_idx",
  "orders_payment_status_created_idx",
  "payment_submissions_utr_idx",
  "order_items_product_id_idx",
];

async function main() {
  const start = Date.now();
  try {
    const info = (await db.query("SELECT current_database() AS db_name, current_user AS db_user, version() AS pg_version")).rows[0];
    const latencyMs = Date.now() - start;

    const tableRows = (
      await db.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      )
    ).rows;
    const presentTables = new Set(tableRows.map((r) => r.tablename));
    const missingTables = REQUIRED_TABLES.filter((t) => !presentTables.has(t));

    const indexRows = (
      await db.query<{ indexname: string }>(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'",
      )
    ).rows;
    const presentIndexes = new Set(indexRows.map((r) => r.indexname));
    const missingIndexes = IMPORTANT_INDEXES.filter((idx) => !presentIndexes.has(idx));

    const migDir = path.resolve("db/migrations");
    const expectedMigrations = fs.existsSync(migDir)
      ? fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()
      : [];
    let appliedMigrations: string[] = [];
    if (presentTables.has("schema_migrations")) {
      appliedMigrations = (
        await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")
      ).rows.map((r) => r.name);
    }
    const pendingMigrations = expectedMigrations.filter((m) => !appliedMigrations.includes(m));

    const counts = {
      products: presentTables.has("products") ? (await db.query("SELECT count(*)::int AS n FROM products")).rows[0].n : 0,
      orders: presentTables.has("orders") ? (await db.query("SELECT count(*)::int AS n FROM orders")).rows[0].n : 0,
      users: presentTables.has("users") ? (await db.query("SELECT count(*)::int AS n FROM users")).rows[0].n : 0,
    };

    const ok = missingTables.length === 0 && pendingMigrations.length === 0;
    console.log(
      JSON.stringify(
        {
          status: ok ? "healthy" : "degraded",
          connection: "connected",
          latencyMs,
          database: info.db_name,
          user: info.db_user,
          postgresVersion: String(info.pg_version).split(",")[0],
          migrations: {
            applied: appliedMigrations,
            pending: pendingMigrations,
          },
          tables: {
            required: REQUIRED_TABLES.length,
            present: REQUIRED_TABLES.length - missingTables.length,
            missing: missingTables,
          },
          indexes: {
            checked: IMPORTANT_INDEXES.length,
            missing: missingIndexes,
          },
          counts,
        },
        null,
        2,
      ),
    );
    if (!ok) process.exitCode = 1;
  } catch (err: any) {
    console.error("Database health check failed:", err?.message || "Unknown error");
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

main();
