/**
 * Width of a section-header number: inhouse hours, field hours, and the
 * business multiplier. Up to three characters (999) share one box. A longer
 * value, including a decimal, grows the box. The value is centered in it.
 */
export function sectionHeaderNumberCh(text: string): number {
  const len = Math.max(String(text ?? "").trim().length, 1);
  return Math.max(3, len);
}
