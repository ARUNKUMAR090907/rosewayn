import { env } from "@/lib/env";
import type { StorageProvider } from "./types";
import { LocalStorageProvider } from "./local";
import { S3CompatibleProvider } from "./s3-compatible";

export * from "./types";
export * from "./validation";
export * from "./local";
export * from "./s3-compatible";

let currentProvider: StorageProvider | null = null;

export function getStorageProvider(): StorageProvider {
  const driver = env().mediaDriver;
  if (!currentProvider || currentProvider.name !== driver) {
    if (driver === "s3" || driver === "r2") {
      currentProvider = new S3CompatibleProvider(driver);
    } else {
      currentProvider = new LocalStorageProvider();
    }
  }
  return currentProvider;
}
