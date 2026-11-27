export interface StorageFile {
  data: Buffer;
  mime: string;
  bytes: number;
}

export interface StorageProvider {
  readonly name: string;
  upload(key: string, data: Buffer, mime: string, isPrivate?: boolean): Promise<{ key: string; url?: string }>;
  download(key: string, isPrivate?: boolean): Promise<StorageFile | null>;
  delete(key: string, isPrivate?: boolean): Promise<void>;
  getPublicUrl(key: string): string;
  getSignedUrl(key: string, expiresInSec?: number): Promise<string>;
  checkHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}
