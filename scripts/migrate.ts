import { loadEnv } from "./_env";
loadEnv();
import { migrate, closePool } from "../src/lib/db";
migrate().then((a) => { console.log(a.length ? `Applied: ${a.join(", ")}` : "Database is up to date."); return closePool(); }).catch((e) => { console.error(e.message); process.exit(1); });
