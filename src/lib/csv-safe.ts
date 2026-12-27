/**
 * Spreadsheet formula guard.
 * A leading apostrophe keeps = + - @ from running when a cell is opened.
 * A plain number, including a negative amount, stays a number.
 */
export function neutralizeFormula(raw: string): string {
  const original = String(raw ?? "");
  const t = original.trim();
  if (!t) return "";
  if (/^-?\d+(\.\d+)?$/.test(t)) return t;
  // trim() drops a leading tab, so the check has to see the raw cell first.
  if (/^[ ]*[=+\-@\t\r]/.test(original) || /^[=+\-@]/.test(t)) return `'${t}`;
  return t;
}

/** One CSV cell, quoted when it contains a comma, quote, or line break. */
export function csvCell(value: string | number): string {
  const safe = typeof value === "number" ? String(value) : neutralizeFormula(String(value ?? ""));
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
