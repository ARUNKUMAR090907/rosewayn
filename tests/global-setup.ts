import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Tests run against REAL PostgreSQL (concurrency/oversell tests are meaningless on a mock).
 * Priority: TEST_DATABASE_URL → otherwise start an embedded PostgreSQL (needs a non-root OS user).
 */
let stop: (() => Promise<void>) | null = null;

export default async function setup() {
  if (!process.env.TEST_DATABASE_URL) {
    try {
      const { default: EmbeddedPostgres } = await import("embedded-postgres");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mb-pg-"));
      const port = 54000 + Math.floor(Math.random() * 1000);
      const pg = new EmbeddedPostgres({
        databaseDir: dir,
        user: "postgres",
        password: "postgres",
        port,
        persistent: false,
        initdbFlags: ["-E", "UTF8", "--locale=C"],
      });
      await pg.initialise();
      await pg.start();
      await pg.createDatabase("cosmetics_test");
      process.env.TEST_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/cosmetics_test`;
      process.env.MIGRATION_DATABASE_URL = process.env.TEST_DATABASE_URL;
      stop = async () => {
        try {
          await pg.stop();
        } catch { }
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch { }
      };
    } catch (e) {
      throw new Error(
        "No TEST_DATABASE_URL set and the embedded PostgreSQL could not start (" + (e as Error).message + ").\n" +
        "Fix: run `docker compose up -d db` and set TEST_DATABASE_URL=postgres://cosmetics:cosmetics@127.0.0.1:5432/cosmetics_test",
      );
    }
  }
  return async () => { if (stop) await stop(); };
}
