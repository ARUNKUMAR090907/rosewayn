import path from "node:path";

/** Lazily-read, validated configuration. Nothing here is ever imported by client components. */
export type Env = ReturnType<typeof env>;

export function env() {
  const e = process.env;
  const isTest = !!e.VITEST || e.NODE_ENV === "test";
  const isProd = e.APP_ENV === "production" || (e.NODE_ENV === "production" && e.APP_ENV !== "development");
  const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build" || process.env.npm_lifecycle_event === "build";

  let appSecret = e.APP_SECRET || (isTest ? "test-secret-test-secret-test-secret-000" : "");
  if (!appSecret || appSecret.length < 32) {
    if (isProd && !isBuildPhase) {
      throw new Error("APP_SECRET must be set to at least 32 characters in production.");
    }
    // Fallback for build phase or dev
    if (!appSecret) {
      appSecret = "dev-only-insecure-secret-dev-only-insecure-32chars";
    }
  }

  // Database URLs: Application pooled connection vs migration direct connection
  let databaseUrl = (isTest && e.TEST_DATABASE_URL) || e.DATABASE_URL;
  if (!databaseUrl) {
    if (isProd && !isBuildPhase) {
      throw new Error("DATABASE_URL must be configured in production.");
    }
    databaseUrl = "postgres://cosmetics:cosmetics@127.0.0.1:5432/cosmetics";
  }

  let migrationDatabaseUrl = (isTest && e.TEST_DATABASE_URL) || e.MIGRATION_DATABASE_URL || e.DATABASE_URL;
  if (!migrationDatabaseUrl) {
    if (isProd && !isBuildPhase) {
      throw new Error("MIGRATION_DATABASE_URL or DATABASE_URL must be configured in production.");
    }
    migrationDatabaseUrl = databaseUrl;
  }

  const mediaDriver = (e.MEDIA_DRIVER || "local").toLowerCase() as "local" | "s3" | "r2";

  return {
    isTest,
    isProd,
    appSecret,
    origin: (e.APP_ORIGIN || "http://localhost:3000").replace(/\/$/, ""),
    databaseUrl,
    migrationDatabaseUrl,
    pgPoolMax: Number(e.PG_POOL_MAX || 10),
    requireMfa: (e.ADMIN_REQUIRE_MFA ?? "true") !== "false",
    trustProxy: (e.TRUST_PROXY ?? "true") !== "false",

    // Media & Storage configuration
    mediaDriver,
    mediaDir: path.resolve(e.MEDIA_DIR || "./storage/media"),
    privateDir: path.resolve(e.PRIVATE_DIR || "./storage/private"),
    maxImageBytes: Number(e.MAX_IMAGE_BYTES || 8 * 1024 * 1024),
    maxVideoBytes: Number(e.MAX_VIDEO_BYTES || 25 * 1024 * 1024),
    maxEvidenceBytes: Number(e.MAX_EVIDENCE_BYTES || 4 * 1024 * 1024),
    s3Bucket: e.S3_BUCKET || e.MEDIA_BUCKET || "",
    s3Region: e.S3_REGION || e.MEDIA_REGION || "auto",
    s3Endpoint: e.S3_ENDPOINT || e.MEDIA_ENDPOINT || "",
    s3AccessKeyId: e.S3_ACCESS_KEY_ID || e.MEDIA_ACCESS_KEY_ID || "",
    s3SecretAccessKey: e.S3_SECRET_ACCESS_KEY || e.MEDIA_SECRET_ACCESS_KEY || "",
    s3PublicUrl: (e.S3_PUBLIC_URL || e.MEDIA_PUBLIC_URL || "").replace(/\/$/, ""),
    s3ForcePathStyle: e.S3_FORCE_PATH_STYLE === "true",

    // Email delivery configuration
    emailProvider: (e.EMAIL_PROVIDER || (isProd ? "resend" : "mock")).toLowerCase() as "resend" | "smtp" | "mock",
    resendApiKey: e.RESEND_API_KEY || e.EMAIL_API_KEY || "",
    smtpHost: e.SMTP_HOST || "",
    smtpPort: Number(e.SMTP_PORT || 587),
    smtpUser: e.SMTP_USER || "",
    smtpPass: e.SMTP_PASS || "",
    smtpSecure: e.SMTP_SECURE === "true",
    emailFrom: e.EMAIL_FROM || "Maison Beauty <hello@maisonbeauty.in>",

    // Admin bootstrap & invitation security
    adminInvitationSecret: e.ADMIN_INVITATION_SECRET || appSecret,

    jobSecret: e.JOB_SECRET || "",
    errorWebhook: e.ERROR_WEBHOOK_URL || "",
    scryptN: isTest ? 1 << 12 : 1 << 16,
  };
}
