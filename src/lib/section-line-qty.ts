import { parseQty } from "./parse-sheet.ts";

/**
 * A section line on the estimate screen. Above this, the estimator adds
 * another line. A qty already stored above the max is shown as stored.
 */
export const SECTION_LINE_QTY_MAX = 9999;

export const SECTION_LINE_QTY_HINT = "Max 9,999. Add another line.";

/**
 * Character width of the qty field. One and two digits share a compact
 * width. A longer draft, including a stored qty past the max, grows.
 */
export function sectionLineQtyCh(text: string): number {
  const len = Math.max(String(text).trim().length, 1);
  return Math.max(2, len);
}

/**
 * True when this keystroke should not land in the field.
 * A stored qty above the max stays editable so the screen can show it.
 */
export function sectionLineQtyBlocked(raw: string, stored: number): boolean {
  if (stored > SECTION_LINE_QTY_MAX) return false;
  const cleaned = String(raw).replace(/,/g, "").trim();
  if (cleaned === "") return false;
  const digits = cleaned.replace(/\D/g, "");
  if (digits.length > 4) return true;
  if (cleaned.endsWith(".")) return false;
  const next = parseQty(cleaned);
  return next != null && next > SECTION_LINE_QTY_MAX;
}

/**
 * Hint when a changed qty is above the max. The stored value is not a
 * change, even when it is already above the max, so a blur does not rewrite it.
 */
export function sectionLineQtyIssue(raw: string, stored: number): string | null {
  const next = parseQty(raw);
  if (next == null || next === stored) return null;
  if (next > SECTION_LINE_QTY_MAX) return SECTION_LINE_QTY_HINT;
  return null;
}
