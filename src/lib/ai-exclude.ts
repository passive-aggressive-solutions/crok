/**
 * Whether a committed accounting row must stay out of a future Local AI prompt.
 * Call this before adding a row. A true result means leave it out. This helper
 * does not read company files and does not build a prompt.
 *
 * Xero imports are excluded. Other formats, and rows that were not imported, are not.
 */

export const IMPORT_SOURCE_FORMATS = ["crok", "qbo", "qbd", "xero", "sage", "freshbooks", "wave"] as const;

export type ImportSourceFormat = (typeof IMPORT_SOURCE_FORMATS)[number];

/** Null when the value is blank or not a format this app writes. */
export function knownSourceFormat(raw: string | null | undefined): ImportSourceFormat | null {
  const s = (raw ?? "").trim().toLowerCase();
  if ((IMPORT_SOURCE_FORMATS as readonly string[]).includes(s)) return s as ImportSourceFormat;
  return null;
}

export function isAiExcluded(
  row: { source_format?: string | null; sourceFormat?: string | null } | null | undefined,
): boolean {
  if (!row) return false;
  const raw = row.source_format ?? row.sourceFormat;
  return knownSourceFormat(raw) === "xero";
}
