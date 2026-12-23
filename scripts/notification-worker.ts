import "dotenv/config";
import { runCleanup, runNotificationCycle } from "../src/lib/background-jobs";

// Optional standalone worker. The web server already runs these jobs (see src/instrumentation.ts);
// both share a database lease, so running this as well never processes the same cycle twice.
const pollIntervalMs = 30_000;
const cleanupIntervalMs = 60 * 60_000;
let stopping = false;
let lastCleanup = 0;

process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

async function main() {
  console.info("PAYTRIVA notification worker started.");
  while (!stopping) {
    try {
      const result = await runNotificationCycle();
      if (result && (result.reminders || result.paymentEvents || result.travelReminders || result.email.sent || result.email.failed)) {
        console.info("PAYTRIVA notification worker completed a polling cycle.", result);
      }
    } catch (error) {
      console.error("PAYTRIVA notification worker cycle failed.", error);
    }
    if (Date.now() - lastCleanup > cleanupIntervalMs) {
      lastCleanup = Date.now();
      await runCleanup().catch((error: unknown) => console.error("PAYTRIVA cleanup failed.", error));
    }
    if (!stopping) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  console.info("PAYTRIVA notification worker stopped.");
}

void main().catch((error: unknown) => {
  console.error("PAYTRIVA notification worker stopped unexpectedly.", error);
  process.exitCode = 1;
});