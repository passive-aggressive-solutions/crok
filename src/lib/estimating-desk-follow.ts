/**
 * What the estimating screen does after one desk or upload-status result.
 * Opening a staged batch must not ask for the desk again. A parse that is
 * still listed as reading is adopted once, then left alone.
 */
import { uploadFollowUp, type UploadPoll } from "./estimating-upload-status.ts";

/** Upload status while a file is still being read. Not the commit progress poll. */
export const UPLOAD_STATUS_POLL_MS = 2000;

export type DeskFollowInput = {
  uploadId: string | null;
  status: UploadPoll | null | undefined;
  parsingIds: readonly string[];
  handled: ReadonlySet<string>;
  uploadPending: boolean;
  commitPending: boolean;
  stepUpOpen: boolean;
};

export type DeskFollowAction = {
  adoptId: string | null;
  handleId: string | null;
  openBatchId: number | null;
  fail: string | null;
  invalidateDesk: boolean;
};

const idle: DeskFollowAction = {
  adoptId: null,
  handleId: null,
  openBatchId: null,
  fail: null,
  invalidateDesk: false,
};

/** One step of the upload follow-up. A handled id never invalidates the desk again. */
export function deskFollow(input: DeskFollowInput): DeskFollowAction {
  if (input.uploadId && input.handled.has(input.uploadId)) return idle;
  if (!input.uploadId) {
    if (input.uploadPending || input.commitPending || input.stepUpOpen) return idle;
    const next = input.parsingIds.find((id) => id && !input.handled.has(id));
    if (!next) return idle;
    return { ...idle, adoptId: next };
  }
  const step = uploadFollowUp(input.status);
  if (step.kind === "wait") return idle;
  if (step.kind === "fail") return { ...idle, handleId: input.uploadId, fail: step.message };
  return {
    adoptId: null,
    handleId: input.uploadId,
    openBatchId: input.stepUpOpen || input.commitPending ? null : step.batchId,
    fail: null,
    invalidateDesk: true,
  };
}

/**
 * How many times the follow-up would refetch the desk if the screen re-rendered
 * this many times with the same payload. A staged batch with nothing left to
 * adopt stays at zero. A ready upload that is still listed as parsing counts once.
 */
export function deskInvalidationCount(input: {
  status: UploadPoll | null | undefined;
  parsingIds: readonly string[];
  ticks: number;
  uploadPending?: boolean;
  commitPending?: boolean;
  stepUpOpen?: boolean;
}): number {
  const handled = new Set<string>();
  let uploadId: string | null = null;
  let invalidations = 0;
  const ticks = Math.max(0, Math.trunc(input.ticks));
  for (let i = 0; i < ticks; i += 1) {
    const action = deskFollow({
      uploadId,
      status: input.status,
      parsingIds: input.parsingIds,
      handled,
      uploadPending: input.uploadPending ?? false,
      commitPending: input.commitPending ?? false,
      stepUpOpen: input.stepUpOpen ?? false,
    });
    if (action.adoptId) uploadId = action.adoptId;
    if (action.handleId) {
      handled.add(action.handleId);
      if (uploadId === action.handleId) uploadId = null;
    }
    if (action.invalidateDesk) invalidations += 1;
  }
  return invalidations;
}

/** The upload box is on screen when nothing is open to review. */
export function showEstimatingUpload(input: {
  batchId: number | null;
  previewPending: boolean;
  hasReview: boolean;
  needsReupload: boolean;
  stopped: boolean;
}): boolean {
  if (input.batchId == null) return true;
  if (input.previewPending || input.hasReview || input.needsReupload || input.stopped) return false;
  return true;
}
