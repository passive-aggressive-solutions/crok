/** Time drop screen: the order is job, then category and cost code, then the start quarter. */
export const START_HINT = "Pick a job, a category and a cost code first.";
export const STOP_JOB_HINT = "Out time stays on the job already started.";
export const OVERLAP_HINT = "That span overlaps time already entered.";
export const CATEGORY_HINT = "Drop a category on the marked block.";

export function startReady(p: { job: boolean; category: boolean; costCode: boolean; needsCostCode: boolean; loading?: boolean }): boolean {
  if (!p.job || !p.category || p.loading) return false;
  return p.needsCostCode ? p.costCode : true;
}

/** A quarter accepts a drop once a start exists, even if the ready gate later flips off. */
export function tileDropEnabled(p: { taken: boolean; weekSubmitted: boolean; ready: boolean; inMin: number | null }): boolean {
  return !p.taken && !p.weekSubmitted && (p.ready || p.inMin != null);
}

export type JobDrop =
  | { kind: "noop" }
  | { kind: "need-setup" }
  | { kind: "set-start"; minute: number }
  | { kind: "set-stop"; inMin: number; outMin: number; save: boolean }
  | { kind: "error"; message: string };

/**
 * Drop a job onto a quarter.
 * The first drop (no start, or a quarter at/before the start) sets the start.
 * A later quarter is the stop — including while the stop is still empty.
 * Saving happens only when a category is already picked.
 */
export function jobDrop(p: {
  weekSubmitted: boolean;
  taken: boolean;
  overlaps: boolean;
  ready: boolean;
  jobKey: string;
  dropKey: string;
  inMin: number | null;
  outMin: number | null;
  minute: number;
  hasCategory: boolean;
}): JobDrop {
  if (p.weekSubmitted || p.taken) return { kind: "noop" };
  if (p.inMin == null || p.minute <= p.inMin) {
    if (p.dropKey !== p.jobKey || !p.ready) return { kind: "need-setup" };
    return { kind: "set-start", minute: p.minute };
  }
  if (p.jobKey && p.dropKey !== p.jobKey) return { kind: "error", message: STOP_JOB_HINT };
  if (p.overlaps) return { kind: "error", message: OVERLAP_HINT };
  return { kind: "set-stop", inMin: p.inMin, outMin: p.minute, save: p.hasCategory };
}

export type MoveEnd =
  | { kind: "noop" }
  | { kind: "set-stop"; inMin: number; outMin: number; save: boolean }
  | { kind: "adjust"; inMin: number; outMin: number }
  | { kind: "error"; message: string };

/**
 * Drag a start or stop tile onto another quarter.
 * While the stop is empty this sets it (and saves when a category is already picked).
 * Stretching a span that already has both ends does not save.
 */
export function moveTimeEnd(p: {
  weekSubmitted: boolean;
  taken: boolean;
  overlaps: boolean;
  which: string;
  inMin: number | null;
  outMin: number | null;
  minute: number;
  hasCategory: boolean;
}): MoveEnd {
  if (p.weekSubmitted || p.taken || p.inMin == null) return { kind: "noop" };
  if (p.outMin == null) {
    if (p.minute === p.inMin) return { kind: "noop" };
    const start = p.minute > p.inMin ? p.inMin : p.minute;
    const end = p.minute > p.inMin ? p.minute : p.inMin;
    if (p.overlaps) return { kind: "error", message: OVERLAP_HINT };
    return { kind: "set-stop", inMin: start, outMin: end, save: p.hasCategory };
  }
  if (p.which === "out") {
    if (p.minute > p.inMin) return { kind: "adjust", inMin: p.inMin, outMin: p.minute };
    return { kind: "noop" };
  }
  if (p.minute < p.outMin) return { kind: "adjust", inMin: p.minute, outMin: p.outMin };
  return { kind: "noop" };
}
