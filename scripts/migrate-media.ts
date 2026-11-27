import { loadEnv } from "./_env";
loadEnv();

import fs from "node:fs";
import path from "node:path";
import { db, closePool } from "../src/lib/db";
import { env } from "../src/lib/env";
import { getStorageProvider, validateStorageKey } from "../src/server/storage/index";

async function main() {
  console.log("=== Maison Beauty Media Migration Tool ===");
  const provider = getStorageProvider();
  console.log(`Configured storage provider: ${provider.name}`);

  if (provider.name === "local") {
    console.log("Storage is currently set to 'local'. To migrate media to cloud object storage, set MEDIA_DRIVER=s3 (or r2) in your .env/.env.local along with your bucket credentials.");
    await closePool();
    return;
  }

  // 1. Migrate public media
  console.log("\n[1/2] Scanning media table for public assets...");
  const mediaRows = (await db.query("SELECT id, storage_key, mime, kind FROM media WHERE deleted_at IS NULL")).rows;
  console.log(`Found ${mediaRows.length} active media record(s) in database.`);

  let publicUploaded = 0;
  let publicSkipped = 0;
  let publicMissing = 0;

  for (const m of mediaRows) {
    const key = m.storage_key;
    try {
      validateStorageKey(key);
    } catch {
      console.warn(`[WARN] Skipping invalid storage key in DB: ${key}`);
      continue;
    }

    const localFile = path.join(env().mediaDir, key);
    if (!fs.existsSync(localFile)) {
      publicMissing++;
      console.warn(`[WARN] Local file not found for key: ${key}`);
      continue;
    }

    // Check if already in remote storage
    const existing = await provider.download(key, false).catch(() => null);
    if (existing && existing.bytes > 0) {
      publicSkipped++;
      continue;
    }

    const data = fs.readFileSync(localFile);
    console.log(`Uploading ${key} (${(data.length / 1024).toFixed(1)} KB)...`);
    await provider.upload(key, data, m.mime || "image/webp", false);
    publicUploaded++;
  }

  // 2. Migrate private payment evidence
  console.log("\n[2/2] Scanning payment_evidence table for private assets...");
  const evidenceRows = (await db.query("SELECT id, storage_key, mime FROM payment_evidence")).rows;
  console.log(`Found ${evidenceRows.length} payment evidence record(s).`);

  let privateUploaded = 0;
  let privateSkipped = 0;
  let privateMissing = 0;

  for (const e of evidenceRows) {
    const key = e.storage_key;
    try {
      validateStorageKey(key);
    } catch {
      continue;
    }

    const localFile = path.join(env().privateDir, key);
    if (!fs.existsSync(localFile)) {
      privateMissing++;
      continue;
    }

    const existing = await provider.download(key, true).catch(() => null);
    if (existing && existing.bytes > 0) {
      privateSkipped++;
      continue;
    }

    const data = fs.readFileSync(localFile);
    console.log(`Uploading private evidence ${key}...`);
    await provider.upload(key, data, e.mime || "image/webp", true);
    privateUploaded++;
  }

  console.log("\n=== Migration Summary ===");
  console.log(`Public media: ${publicUploaded} uploaded, ${publicSkipped} already remote, ${publicMissing} local missing`);
  console.log(`Private evidence: ${privateUploaded} uploaded, ${privateSkipped} already remote, ${privateMissing} local missing`);
  console.log("Migration complete.\n");

  await closePool();
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
