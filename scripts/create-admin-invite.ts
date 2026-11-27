import { loadEnv } from "./_env";
loadEnv();

import { db, closePool } from "../src/lib/db";
import { env } from "../src/lib/env";
import { createAdminInvitation, type AdminRole } from "../src/server/admin-auth";

function parseArgs() {
  const args = process.argv.slice(2);
  let email: string | undefined;
  let role: AdminRole = "owner";
  let days = 7;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--email" && args[i + 1]) {
      email = args[++i];
    } else if (args[i] === "--role" && args[i + 1]) {
      const r = args[++i].toLowerCase();
      if (["owner", "catalog_manager", "order_manager"].includes(r)) {
        role = r as AdminRole;
      } else {
        console.error(`Invalid role: ${r}. Allowed: owner, catalog_manager, order_manager`);
        process.exit(1);
      }
    } else if (args[i] === "--days" && args[i + 1]) {
      days = parseInt(args[++i], 10) || 7;
    }
  }
  return { email, role, days };
}

async function main() {
  const { email, role, days } = parseArgs();

  console.log("Generating secure administrator invitation...");
  const inv = await createAdminInvitation(db, null, {
    email: email || null,
    role,
    expiresInDays: days,
  });

  const regUrl = `${env().origin}/admin/register?code=${encodeURIComponent(inv.code)}${email ? `&email=${encodeURIComponent(email)}` : ""}`;

  console.log("\n=======================================================");
  console.log("       MAISON BEAUTY - SECURE ADMIN INVITATION         ");
  console.log("=======================================================");
  console.log(`  Registration Code :  ${inv.code}`);
  console.log(`  Assigned Role     :  ${inv.role}`);
  console.log(`  Assigned Email    :  ${inv.email || "(Any email allowed)"}`);
  console.log(`  Expires At        :  ${inv.expiresAt.toISOString()}`);
  console.log(`  Registration URL  :  ${regUrl}`);
  console.log("-------------------------------------------------------");
  console.log("  SECURITY INSTRUCTIONS:");
  console.log("  1. This code is shown ONLY ONCE and stored as SHA-256.");
  console.log("  2. Deliver this code securely to the intended admin.");
  console.log("  3. Admin registration requires real email OTP verification.");
  console.log("  4. After registration, this code is permanently consumed.");
  console.log("=======================================================\n");

  await closePool();
}

main().catch((err) => {
  console.error("Error creating invitation:", err.message);
  process.exit(1);
});
