import fs from "node:fs";
import path from "node:path";
import { env } from "@/lib/env";
import { signToken } from "@/lib/crypto";
import type { StorageFile, StorageProvider } from "./types";
import { validateStorageKey } from "./validation";

export class LocalStorageProvider implements StorageProvider {
  readonly name = "local";

  private getDir(isPrivate?: boolean): string {
    const dir = isPrivate ? env().privateDir : env().mediaDir;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private getPath(key: string, isPrivate?: boolean): string {
    validateStorageKey(key);
    return path.join(this.getDir(isPrivate), key);
  }

  async upload(key: string, data: Buffer, mime: string, isPrivate?: boolean): Promise<{ key: string; url?: string }> {
    const p = this.getPath(key, isPrivate);
    fs.writeFileSync(p, data, { mode: isPrivate ? 0o600 : 0o640 });
    return {
      key,
      url: isPrivate ? undefined : `${env().origin}/api/media/${key}`,
    };
  }

  async download(key: string, isPrivate?: boolean): Promise<StorageFile | null> {
    const p = this.getPath(key, isPrivate);
    if (!fs.existsSync(p)) return null;
    const data = fs.readFileSync(p);
    return {
      data,
      mime: isPrivate ? "application/octet-stream" : "application/octet-stream",
      bytes: data.length,
    };
  }

  async delete(key: string, isPrivate?: boolean): Promise<void> {
    const p = this.getPath(key, isPrivate);
    try {
      if (fs.existsSync(p)) fs.rmSync(p, { force: true });
    } catch {}
  }

  getPublicUrl(key: string): string {
    validateStorageKey(key);
    return `${env().origin}/api/media/${key}`;
  }

  async getSignedUrl(key: string, expiresInSec = 900): Promise<string> {
    validateStorageKey(key);
    const token = signToken({ key, priv: true }, expiresInSec);
    return `${env().origin}/api/admin/evidence/${key}?token=${encodeURIComponent(token)}`;
  }

  async checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      const dir = this.getDir(false);
      fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
      return { ok: true, latencyMs: Date.now() - start };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - start, error: e?.message || "Local storage unreadable" };
    }
  }
}
