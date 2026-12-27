import { ContractReviewError, cleanReviewDate } from "./contract-review-core.ts";

/**
 * This estimate due date lives on the estimate (`projects.bid_due`).
 * A new estimate needs a name, a customer, and this date.
 * An estimate that already exists can stay blank and can still be saved.
 */

export const ESTIMATE_CREATE_REQUIRED = "Enter a name, a customer, and this estimate due date.";

export function cleanEstimateDue(value: unknown): string | null {
  if (value == null || String(value).trim() === "") return null;
  try {
    return cleanReviewDate(value);
  } catch (err) {
    if (err instanceof ContractReviewError) throw new Error(err.message);
    throw err;
  }
}

/** Null when the draft can be created. Otherwise the message to show. */
export function newEstimateBlock(input: {
  name?: string | null;
  client?: string | null;
  bidDue?: unknown;
}): string | null {
  const name = String(input.name ?? "").trim();
  const client = String(input.client ?? "").trim();
  let bidDue: string | null;
  try {
    bidDue = cleanEstimateDue(input.bidDue);
  } catch (err) {
    return err instanceof Error && err.message ? err.message : "Use a real date.";
  }
  if (!name || !client || !bidDue) return ESTIMATE_CREATE_REQUIRED;
  return null;
}

export function assertNewEstimate(input: {
  name?: string | null;
  client?: string | null;
  bidDue?: unknown;
}): { name: string; client: string; bidDue: string } {
  const blocked = newEstimateBlock(input);
  if (blocked) throw new Error(blocked);
  return {
    name: String(input.name ?? "").trim(),
    client: String(input.client ?? "").trim(),
    bidDue: cleanEstimateDue(input.bidDue) as string,
  };
}

/** A later save keeps the stored date when the caller did not send one. Blank clears it. */
export function estimateDueForSave(current: string | null | undefined, next: unknown): string | null {
  if (next === undefined) return current ?? null;
  return cleanEstimateDue(next);
}

/**
 * A date column as YYYY-MM-DD.
 * The driver turns a date-only value into UTC midnight. That calendar day stays.
 * A Date built in local time, and not on UTC midnight, keeps the local calendar day.
 */
export function civilDate(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const utcMidnight =
      value.getUTCHours() === 0 &&
      value.getUTCMinutes() === 0 &&
      value.getUTCSeconds() === 0 &&
      value.getUTCMilliseconds() === 0;
    const year = utcMidnight ? value.getUTCFullYear() : value.getFullYear();
    const month = utcMidnight ? value.getUTCMonth() : value.getMonth();
    const day = utcMidnight ? value.getUTCDate() : value.getDate();
    return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  const text = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}
