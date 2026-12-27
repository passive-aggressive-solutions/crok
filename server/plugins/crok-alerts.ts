/**
 * Production node-server hook: start the five-minute alert check
 * (src/lib/alerts.server.ts). With every rule off a check reads and writes
 * nothing. CROK_ALERTS_POLL=0 keeps the timer from starting at all.
 * Dev (vite dev) does not load this.
 */
import { ensureAlertPoll } from "../../src/lib/alerts.server.ts";

export default function crokAlerts(): void {
  ensureAlertPoll();
}
