/**
 * Collapsed state for the estimate desk cards. One choice per person, in this browser.
 * `summary` is the Estimate Details card. The stored name stays so a remembered choice still applies.
 */

export type JobCard = "summary" | "schedule" | "job-info" | "markup" | "cost";

export function jobCardStorageKey(userId: string, card: JobCard): string {
  return `crok.job-card.v1:${userId.trim() || "this-browser"}:${card}`;
}

export function readJobCardOpen(raw: string | null): boolean | null {
  if (raw === "open") return true;
  if (raw === "closed") return false;
  return null;
}

export function writeJobCardOpen(key: string, open: boolean): void {
  try {
    localStorage.setItem(key, open ? "open" : "closed");
  } catch {
    /* this visit still toggles */
  }
}
