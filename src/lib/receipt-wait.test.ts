import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  WAIT_MESSAGES,
  WAIT_STEPS,
  formatElapsed,
  isWaiting,
  queueLine,
  slowHint,
  statusLabel,
  stepStates,
  waitMessage,
  waitPhase,
} from "./receipt-wait.ts";

describe("waitPhase", () => {
  it("maps real document statuses", () => {
    assert.equal(waitPhase({ status: "uploading" }), "uploading");
    assert.equal(waitPhase({ status: "queued" }), "queued");
    assert.equal(waitPhase({ status: "queued", readErrors: 1 }), "retrying");
    assert.equal(waitPhase({ status: "ocr" }), "reading");
    assert.equal(waitPhase({ status: "extracted", summary: "Ace Hardware receipt" }), "ready");
    assert.equal(
      waitPhase({
        status: "extracted",
        summary: "Could not read after 3 tries. Enter it by hand.",
      }),
      "failed",
    );
    assert.equal(waitPhase({ status: "queued", readFailed: true }), "failed");
    assert.equal(waitPhase({ status: "mystery" }), "queued");
  });
  it("knows which phases are still waiting", () => {
    assert.ok(isWaiting("queued"));
    assert.ok(isWaiting("reading"));
    assert.ok(!isWaiting("ready"));
    assert.ok(!isWaiting("failed"));
  });
});

describe("stepStates", () => {
  it("has one state per step", () => {
    for (const p of ["uploading", "queued", "retrying", "reading", "ready", "failed"] as const) {
      assert.equal(stepStates(p).length, WAIT_STEPS.length);
    }
  });
  it("lights the one-pass read steps together", () => {
    assert.deepEqual(stepStates("reading"), ["done", "done", "active", "active", "active", "todo"]);
    assert.deepEqual(stepStates("queued"), ["done", "active", "todo", "todo", "todo", "todo"]);
    assert.ok(stepStates("ready").every((s) => s === "done"));
    assert.equal(stepStates("failed")[2], "failed");
  });
});

describe("copy", () => {
  it("rotates messages and offsets by seed", () => {
    const list = WAIT_MESSAGES.reading;
    assert.equal(waitMessage("reading", 0), list[0]);
    assert.equal(waitMessage("reading", 4500), list[1]);
    assert.equal(waitMessage("reading", 4500 * list.length), list[0]);
    assert.equal(waitMessage("reading", 0, 2), list[2]);
    assert.equal(waitMessage("queued", -100), WAIT_MESSAGES.queued[0]);
  });
  it("labels every phase", () => {
    assert.equal(statusLabel("queued"), "In line");
    assert.equal(statusLabel("reading"), "Reading receipt");
  });
  it("describes queue position only when known", () => {
    assert.equal(queueLine(null), null);
    assert.equal(queueLine(undefined), null);
    assert.equal(queueLine(0), "You're next");
    assert.equal(queueLine(1), "1 ahead of you");
    assert.equal(queueLine(4), "4 ahead of you");
  });
  it("formats elapsed time", () => {
    assert.equal(formatElapsed(-5000), "0:00");
    assert.equal(formatElapsed(7000), "0:07");
    assert.equal(formatElapsed(161_000), "2:41");
    assert.equal(formatElapsed(3_789_000), "1:03:09");
  });
  it("reassures on long waits", () => {
    assert.equal(slowHint("queued", 10_000), null);
    assert.match(slowHint("queued", 4 * 60_000) ?? "", /safe to leave/);
    assert.match(slowHint("reading", 120_000) ?? "", /Still on it/);
  });
});
