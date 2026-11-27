import { loadEnv } from "./_env";
loadEnv();

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { pool, closePool } from "../src/lib/db";
import { env } from "../src/lib/env";

const BACKUP_DIR = path.resolve("./backups");

function deriveKey(secret: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", secret, "maison-beauty", "db-backup-v1", 32));
}

function encrypt(buffer: Buffer, secret: string): Buffer {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: [4B magic 'MBKP'] [1B version 1] [12B IV] [16B AuthTag] [Ciphertext]
  const magic = Buffer.from("MBKP", "ascii");
  const version = Buffer.from([1]);
  return Buffer.concat([magic, version, iv, tag, ciphertext]);
}

async function dumpDatabaseTables(): Promise<string> {
  const p = pool();
  const tablesRes = await p.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
  );
  const tables: string[] = tablesRes.rows.map((r) => r.tablename);

  const dumpLines: string[] = [
    "-- MAISON BEAUTY DATABASE BACKUP",
    `-- Generated: ${new Date().toISOString()}`,
    "-- Character Encoding: UTF-8",
    "SET client_encoding = 'UTF8';",
    "BEGIN;",
  ];

  for (const table of tables) {
    if (table === "schema_migrations") continue;
    const rowsRes = await p.query(`SELECT * FROM "${table}"`);
    if (rowsRes.rows.length === 0) continue;

    dumpLines.push(`-- Table: ${table}`);
    for (const row of rowsRes.rows) {
      const cols = Object.keys(row);
      const vals = cols.map((col) => {
        const v = row[col];
        if (v === null) return "NULL";
        if (typeof v === "number" || typeof v === "boolean") return String(v);
        if (typeof v === "object") return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
        return `'${String(v).replace(/'/g, "''")}'`;
      });
      dumpLines.push(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${vals.join(",")}) ON CONFLICT DO NOTHING;`);
    }
  }

  dumpLines.push("COMMIT;");
  return dumpLines.join("\n");
}

async function main() {
  console.log("=== Maison Beauty Database Backup ===");
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `backup-${timestamp}.sql.enc`;
  const targetPath = path.join(BACKUP_DIR, filename);

  const secret = process.env.BACKUP_ENCRYPTION_KEY || env().appSecret;
  if (!secret || secret.length < 32) {
    throw new Error("A secure 32+ character key is required to encrypt database backups.");
  }

  console.log("Dumping database tables...");
  const sqlDump = await dumpDatabaseTables();
  const rawBuffer = Buffer.from(sqlDump, "utf8");

  console.log(`Raw dump size: ${(rawBuffer.length / 1024).toFixed(2)} KB`);
  console.log("Encrypting backup with AES-256-GCM...");
  const encrypted = encrypt(rawBuffer, secret);

  fs.writeFileSync(targetPath, encrypted);
  console.log(`Encrypted backup created: ${targetPath} (${(encrypted.length / 1024).toFixed(2)} KB)`);

  // Retention cleanup: retain last 14 days
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith("backup-") && f.endsWith(".sql.enc"));
  const cutoff = Date.now() - 14 * 86400_000;
  for (const f of files) {
    const filePath = path.join(BACKUP_DIR, f);
    const stat = fs.statSync(filePath);
    if (stat.mtimeMs < cutoff) {
      fs.rmSync(filePath);
      console.log(`Pruned old backup: ${f}`);
    }
  }

  console.log("Backup completed successfully.\n");
  await closePool();
}

main().catch((err) => {
  console.error("Backup failed:", err.message);
  process.exit(1);
});
