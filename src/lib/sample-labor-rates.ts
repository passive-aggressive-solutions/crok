/**
 * Realistic labor rates for the $85 placeholder on sample and demo shops.
 * Migration 0097 uses the same words, in the same order. A test fails if they drift.
 *
 * Travel and per diem are left at $85 on purpose. Operator is already $85.
 * A name that matches none of these stays at $85.
 */

function word(name: string, w: string): boolean {
  return new RegExp(`(?:^|[^a-z])${w}(?:[^a-z]|$)`, "i").test(name);
}

/** The rate that replaces a placeholder $85, or null when the line should stay at $85. */
export function placeholderLaborRate(name: string): number | null {
  const n = String(name ?? "");
  if (word(n, "travel") || /(?:^|[^a-z])per[\s_-]*diem(?:[^a-z]|$)/i.test(n)) return null;
  if (/(?:^|[^a-z])project[\s_-]*manager(?:[^a-z]|$)/i.test(n)) return 115;
  if (word(n, "superintendent")) return 105;
  if (word(n, "programmer") || word(n, "plc")) return 110;
  if (word(n, "drafter") || word(n, "cad")) return 75;
  if (word(n, "estimator")) return 95;
  if (word(n, "engineer")) return 125;
  if (word(n, "foreman")) return 90;
  if (word(n, "journeyman")) return 80;
  if (word(n, "electrician") || word(n, "plumber") || word(n, "welder") || /fitter/i.test(n)) return 80;
  if (word(n, "apprentice")) return 50;
  if (word(n, "helper") || word(n, "laborer")) return 42;
  return null;
}
