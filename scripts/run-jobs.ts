/** Run scheduled jobs once (expire stale orders, schedule reminders, dispatch due messages). Run from cron every 5 minutes, or call POST /api/jobs/run with JOB_SECRET. */
import { loadEnv } from "./_env";
loadEnv();
import { closePool, db } from "../src/lib/db";
import { expireStaleOrders } from "../src/server/payments";
import { dispatchDue, scheduleAbandonedCheckoutReminders, scheduleBirthdayOffers, scheduleReplenishmentReminders } from "../src/server/notifications";
import { purgeRateLimits } from "../src/lib/rate-limit";
async function main() {
  const expired = await expireStaleOrders();
  await scheduleAbandonedCheckoutReminders(db); await scheduleReplenishmentReminders(db); await scheduleBirthdayOffers(db);
  const dispatched = await dispatchDue(db); await purgeRateLimits();
  console.log(JSON.stringify({ expired, dispatched }));
  await closePool();
}
main().catch(async (e) => { console.error(e.message ?? e); await closePool().catch(() => {}); process.exit(1); });
