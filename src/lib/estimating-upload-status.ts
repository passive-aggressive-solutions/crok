/**
 * What the estimating screen does with one upload-status poll.
 * A missing body is a wait or a plain failure. It never reads batchId off undefined.
 */

export type UploadPoll =
  | { state: "staging" }
  | { state: "ready"; batchId: number }
  | { state: "failed"; message: string };

export type UploadFollowUp =
  | { kind: "wait" }
  | { kind: "open"; batchId: number }
  | { kind: "fail"; message: string };

const FAILED = "Could not read that workbook.";

export function uploadFollowUp(status: UploadPoll | null | undefined): UploadFollowUp {
  if (status == null || status.state === "staging") return { kind: "wait" };
  if (status.state === "ready" && Number.isInteger(status.batchId) && status.batchId > 0) {
    return { kind: "open", batchId: status.batchId };
  }
  if (status.state === "failed" && status.message.trim()) return { kind: "fail", message: status.message };
  return { kind: "fail", message: FAILED };
}
