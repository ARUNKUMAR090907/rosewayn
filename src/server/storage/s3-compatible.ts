import crypto from "node:crypto";
import { env } from "@/lib/env";
import type { StorageFile, StorageProvider } from "./types";
import { validateStorageKey } from "./validation";

export interface S3Config {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl?: string;
  forcePathStyle?: boolean;
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export class S3CompatibleProvider implements StorageProvider {
  readonly name: string;
  private config: S3Config;

  constructor(name = "s3", config?: Partial<S3Config>) {
    this.name = name;
    const e = env();
    this.config = {
      bucket: config?.bucket || e.s3Bucket,
      region: config?.region || e.s3Region || "auto",
      endpoint: (config?.endpoint || e.s3Endpoint || "").replace(/\/$/, ""),
      accessKeyId: config?.accessKeyId || e.s3AccessKeyId,
      secretAccessKey: config?.secretAccessKey || e.s3SecretAccessKey,
      publicUrl: (config?.publicUrl || e.s3PublicUrl || "").replace(/\/$/, ""),
      forcePathStyle: config?.forcePathStyle ?? e.s3ForcePathStyle ?? true,
    };
  }

  private isConfigured(): boolean {
    return !!(this.config.bucket && this.config.endpoint && this.config.accessKeyId && this.config.secretAccessKey);
  }

  private getUrl(key: string, isPrivate?: boolean): { url: URL; host: string; path: string } {
    validateStorageKey(key);
    const prefix = isPrivate ? "private/" : "public/";
    const objectKey = `${prefix}${key}`;

    let base = this.config.endpoint;
    if (!base.startsWith("http://") && !base.startsWith("https://")) {
      base = `https://${base}`;
    }

    const u = new URL(base);
    let pathname: string;
    if (this.config.forcePathStyle) {
      pathname = `/${this.config.bucket}/${objectKey}`;
    } else {
      u.hostname = `${this.config.bucket}.${u.hostname}`;
      pathname = `/${objectKey}`;
    }
    u.pathname = pathname;
    return { url: u, host: u.host, path: u.pathname };
  }

  private signHeaders(method: string, u: URL, headers: Record<string, string>, payloadHash: string): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);

    headers["host"] = u.host;
    headers["x-amz-date"] = amzDate;
    headers["x-amz-content-sha256"] = payloadHash;

    const sortedHeaderKeys = Object.keys(headers).map((k) => k.toLowerCase()).sort();
    const signedHeaders = sortedHeaderKeys.join(";");

    const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k].trim()}\n`).join("");

    const canonicalRequest = [
      method,
      encodeURI(u.pathname),
      u.searchParams.toString(),
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${this.config.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = hmac(`AWS4${this.config.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.config.region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

    headers["authorization"] = `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return headers;
  }

  async upload(key: string, data: Buffer, mime: string, isPrivate?: boolean): Promise<{ key: string; url?: string }> {
    if (!this.isConfigured()) {
      throw new Error(`Storage provider ${this.name} is selected but credentials are not configured.`);
    }
    const { url } = this.getUrl(key, isPrivate);
    const payloadHash = sha256Hex(data);

    const headers: Record<string, string> = {
      "content-type": mime,
      "content-length": String(data.length),
    };

    this.signHeaders("PUT", url, headers, payloadHash);

    const res = await fetch(url.toString(), {
      method: "PUT",
      headers,
      body: new Uint8Array(data),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`S3/R2 upload failed with status ${res.status}: ${errText.slice(0, 300)}`);
    }

    return {
      key,
      url: isPrivate ? undefined : this.getPublicUrl(key),
    };
  }

  async download(key: string, isPrivate?: boolean): Promise<StorageFile | null> {
    if (!this.isConfigured()) return null;
    const { url } = this.getUrl(key, isPrivate);
    const headers: Record<string, string> = {};
    this.signHeaders("GET", url, headers, "UNSIGNED-PAYLOAD");

    try {
      const res = await fetch(url.toString(), { method: "GET", headers });
      if (res.status === 404) return null;
      if (!res.ok) return null;
      const ab = await res.arrayBuffer();
      return {
        data: Buffer.from(ab),
        mime: res.headers.get("content-type") || "application/octet-stream",
        bytes: ab.byteLength,
      };
    } catch {
      return null;
    }
  }

  async delete(key: string, isPrivate?: boolean): Promise<void> {
    if (!this.isConfigured()) return;
    const { url } = this.getUrl(key, isPrivate);
    const headers: Record<string, string> = {};
    this.signHeaders("DELETE", url, headers, "UNSIGNED-PAYLOAD");

    try {
      await fetch(url.toString(), { method: "DELETE", headers });
    } catch {}
  }

  getPublicUrl(key: string): string {
    validateStorageKey(key);
    if (this.config.publicUrl) {
      return `${this.config.publicUrl}/public/${key}`;
    }
    const { url } = this.getUrl(key, false);
    return url.toString();
  }

  async getSignedUrl(key: string, expiresInSec = 900): Promise<string> {
    validateStorageKey(key);
    if (!this.isConfigured()) {
      return `${env().origin}/api/admin/evidence/${key}`;
    }
    const { url } = this.getUrl(key, true);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/${this.config.region}/s3/aws4_request`;

    url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
    url.searchParams.set("X-Amz-Credential", `${this.config.accessKeyId}/${credentialScope}`);
    url.searchParams.set("X-Amz-Date", amzDate);
    url.searchParams.set("X-Amz-Expires", String(expiresInSec));
    url.searchParams.set("X-Amz-SignedHeaders", "host");

    url.searchParams.sort();

    const canonicalRequest = [
      "GET",
      encodeURI(url.pathname),
      url.searchParams.toString(),
      `host:${url.host}\n`,
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");

    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = hmac(`AWS4${this.config.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.config.region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

    url.searchParams.set("X-Amz-Signature", signature);
    return url.toString();
  }

  async checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    if (!this.isConfigured()) {
      return { ok: false, latencyMs: 0, error: `Credentials for ${this.name} are missing.` };
    }
    try {
      const u = new URL(this.config.endpoint);
      if (this.config.forcePathStyle) {
        u.pathname = `/${this.config.bucket}`;
      } else {
        u.hostname = `${this.config.bucket}.${u.hostname}`;
      }
      const headers: Record<string, string> = {};
      this.signHeaders("HEAD", u, headers, "UNSIGNED-PAYLOAD");
      const res = await fetch(u.toString(), { method: "HEAD", headers });
      if (res.ok || res.status === 200 || res.status === 403) {
        return { ok: res.status === 200, latencyMs: Date.now() - start };
      }
      return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}` };
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - start, error: e?.message || "Storage connection error" };
    }
  }
}
