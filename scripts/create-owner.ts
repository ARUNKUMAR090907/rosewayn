/** Create the first owner account. Prompts for the password (hidden); never takes it from the command line or env. */
import { loadEnv } from "./_env";
loadEnv();
import readline from "node:readline";
import { closePool, db, migrate } from "../src/lib/db";
import { createStaffUser } from "../src/server/auth";

function ask(q: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) { (rl as any)._writeToOutput = (s: string) => { if (s.includes(q)) process.stdout.write(s); else if (s === "\r\n" || s === "\n") process.stdout.write(s); }; }
    rl.question(q, (a) => { rl.close(); resolve(a); });
  });
}
async function main() {
  await migrate();
  const owners = (await db.query("SELECT count(*)::int AS n FROM users WHERE role = 'owner'")).rows[0].n;
  if (owners > 0) console.log(`Note: ${owners} owner account(s) already exist. Creating another.`);
  const email = (process.argv[2] || (await ask("Owner email: "))).trim();
  const name = (await ask("Name (optional): ")).trim();
  const pw = await ask("Password (10+ characters, input hidden): ", true);
  const pw2 = await ask("Repeat password: ", true);
  if (pw !== pw2) { console.error("Passwords do not match."); process.exit(1); }
  await createStaffUser({ id: null, email: "cli", role: "system" }, { email, password: pw, name: name || undefined, role: "owner" });
  console.log(`Owner created: ${email}. Sign in at /admin — you'll be asked to set up two-factor authentication.`);
  await closePool();
}
main().catch(async (e) => { console.error(e.message ?? e); await closePool().catch(() => {}); process.exit(1); });
