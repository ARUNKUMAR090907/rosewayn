import { loadEnv } from "./_env";
loadEnv();

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pool, closePool } from "../src/lib/db";
import { env } from "../src/lib/env";

function deriveKey(secret: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", secret, "maison-beauty", "db-backup-v1", 32));
}

function decrypt(buffer: Buffer, secret: string): Buffer {
  const magic = buffer.subarray(0, 4).toString("ascii");
  if (magic !== "MBKP") {
    throw new Error("Invalid backup file: missing MBKP magic header.");
  }
  const version = buffer[4];
  if (version !== 1) {
    throw new Error(`Unsupported backup format version: ${version}`);
  }

  const iv = buffer.subarray(5, 17);
  const tag = buffer.subarray(17, 33);
  const ciphertext = buffer.subarray(33);

  const key = deriveKey(secret);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

async function main() {
  const backupFile = process.argv[2];
  if (!backupFile) {
    console.error("Usage: tsx scripts/restore-db.ts <path-to-backup.sql.enc>");
    process.exit(1);
  }

  const resolvedPath = path.resolve(backupFile);
  if (!fs.existsSync(resolvedPath)) {
    console.error(`Backup file not found: ${resolvedPath}`);
    process.exit(1);
  }

  const secret = process.env.BACKUP_ENCRYPTION_KEY || env().appSecret;
  console.log(`Reading and decrypting: ${resolvedPath}...`);
  const encryptedData = fs.readFileSync(resolvedPath);
  let decryptedSql: string;

  try {
    const raw = decrypt(encryptedData, secret);
    decryptedSql = raw.toString("utf8");
    console.log(`Successfully authenticated & decrypted dump (${(raw.length / 1024).toFixed(2)} KB).`);
  } catch (err: any) {
    console.error("Decryption failed! Authentication tag mismatch or incorrect key.");
    process.exit(1);
  }

  console.log("Applying backup to database...");
  const p = pool();
  const client = await p.connect();

  try {
    await client.query("SET client_encoding = 'UTF8'");
    await client.query(decryptedSql);
    console.log("Database restoration completed successfully.");
  } catch (err: any) {
    console.error("Restoration SQL error:", err.message);
    process.exit(1);
  } finally {
    client.release();
    await closePool();
  }
}

main().catch((err) => {
  console.error("Restore process failed:", err.message);
  process.exit(1);
});
