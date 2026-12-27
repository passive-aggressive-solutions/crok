import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deskInvalidationCount, showEstimatingUpload, UPLOAD_STATUS_POLL_MS } from "./estimating-desk-follow.ts";

const desk = readFileSync(join(import.meta.dirname, "..", "components", "estimating-workbook-desk.tsx"), "utf8");

describe("estimating desk follow-up", () => {
  it("keeps desk fetches bounded while a staged batch stays on screen", () => {
    // The screen asks once per follow-up step. 600 steps is far more than a
    // minute of re-renders. A staged batch with nothing left to adopt stays at 0.
    // A ready upload that is still listed as parsing invalidates the desk once.
    assert.equal(deskInvalidationCount({
      status: { state: "ready", batchId: 16 },
      parsingIds: [],
      ticks: 600,
    }), 0);
    assert.equal(deskInvalidationCount({
      status: { state: "ready", batchId: 16 },
      parsingIds: ["up-1"],
      ticks: 600,
    }), 1);
    assert.equal(deskInvalidationCount({
      status: { state: "staging" },
      parsingIds: ["up-1"],
      ticks: 600,
    }), 0);
    assert.equal(UPLOAD_STATUS_POLL_MS >= 1000 && UPLOAD_STATUS_POLL_MS <= 2000, true);
    assert.match(desk, /deskFollow\(/);
    assert.match(desk, /deskInvalidationCount|UPLOAD_STATUS_POLL_MS/);
    assert.match(desk, /refetchInterval: false/);
    assert.match(desk, /UPLOAD_STATUS_POLL_MS/);
    assert.doesNotMatch(desk, /refetchInterval:\s*\d/);
    assert.match(desk, /commitEstimatingImport\(\{ data: \{ batchId: target/);
    assert.doesNotMatch(desk, /onUndo=\{\(id\) => \{\s*setBatchId\(id\)/);
    assert.match(desk, /data-testid="estimating-upload"/);
  });

  it("shows the upload box when no batch is open to review", () => {
    assert.equal(showEstimatingUpload({
      batchId: null,
      previewPending: false,
      hasReview: false,
      needsReupload: false,
      stopped: false,
    }), true);
    assert.equal(showEstimatingUpload({
      batchId: 16,
      previewPending: false,
      hasReview: false,
      needsReupload: false,
      stopped: false,
    }), true);
    assert.equal(showEstimatingUpload({
      batchId: 16,
      previewPending: true,
      hasReview: false,
      needsReupload: false,
      stopped: false,
    }), false);
    assert.equal(showEstimatingUpload({
      batchId: 16,
      previewPending: false,
      hasReview: true,
      needsReupload: false,
      stopped: false,
    }), false);
    assert.match(desk, /showEstimatingUpload\(/);
  });
});
