/** The load-test mark. No node imports, so a screen can read it. */
export const LOADTEST_PREFIX = "LOADTEST-";
export const LOADTEST_DISCIPLINE = "loadtest";

export function isLoadtestDrawing(row: { drawingNumber?: string | null; discipline?: string | null }): boolean {
  return (row.drawingNumber ?? "").startsWith(LOADTEST_PREFIX) && (row.discipline ?? "") === LOADTEST_DISCIPLINE;
}
