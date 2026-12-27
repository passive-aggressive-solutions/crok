/**
 * The job header links to /print/<estimate number> only while that estimate
 * is still the print target. A cleared source_estimate_id, or a number that
 * no longer opens the estimate, is plain text.
 */

export type SourceEstimateLink = {
  sourceRef: string;
  /** The job project's source_estimate_id. Null when the link was cleared. Omit when this field job has no project. */
  sourceEstimateId?: number | null;
  /** The project whose number is the estimate ref, when one still exists. */
  printTargetId: number | null;
};

export function sourceEstimateRemoved(input: SourceEstimateLink): boolean {
  if (!input.sourceRef.trim()) return false;
  if (input.printTargetId == null) return true;
  if (input.sourceEstimateId === null) return true;
  if (
    input.sourceEstimateId != null &&
    input.sourceEstimateId > 0 &&
    input.sourceEstimateId !== input.printTargetId
  ) {
    return true;
  }
  return false;
}
