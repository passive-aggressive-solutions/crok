/**
 * The Compare tab: pick A and B, each a drawing and one of its revisions.
 * The server still checks access and refuses a pair it cannot compare.
 */
export type ComparePick = { drawingId: string; revisionId: string };

export type CompareArgs = {
  leftDrawingId: string;
  leftRevisionId?: string;
  rightDrawingId?: string;
  rightRevisionId?: string;
};

export const COMPARE_INSTRUCTION = "Pick the older drawing as A and the newer one as B, then Compare.";
export const COMPARE_PICK_BOTH = "Pick a drawing for A and for B.";
export const COMPARE_PICK_DIFFERENT = "A and B are the same file and revision.";

export function comparePlan(a: Partial<ComparePick> | null, b: Partial<ComparePick> | null): { ok: true; args: CompareArgs } | { ok: false; message: string } {
  if (!a?.drawingId || !b?.drawingId) return { ok: false, message: COMPARE_PICK_BOTH };
  if (a.drawingId === b.drawingId && (a.revisionId ?? "") === (b.revisionId ?? "")) return { ok: false, message: COMPARE_PICK_DIFFERENT };
  return {
    ok: true,
    args: {
      leftDrawingId: a.drawingId,
      leftRevisionId: a.revisionId || undefined,
      rightDrawingId: b.drawingId,
      rightRevisionId: b.revisionId || undefined,
    },
  };
}

/** Only drawings can be drawn and compared. */
export function comparable(kind: string): boolean {
  return kind === "dwg" || kind === "dxf";
}
