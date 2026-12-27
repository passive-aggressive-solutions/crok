import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { jobDrop, moveTimeEnd, startReady, tileDropEnabled } from "./time-flow.ts";
import { checkTimeCostCode, timeCodeChoices } from "./cost-codes-core.ts";

const real = { id: 1, active: true, isDefault: false };
const tbd = { id: 9, active: true, isDefault: true };
const archived = { id: 2, active: false, isDefault: false };

describe("time drop flow", () => {
  it("keeps start tiles off until job, category and cost code are picked", () => {
    assert.equal(startReady({ job: false, category: true, costCode: true, needsCostCode: true }), false);
    assert.equal(startReady({ job: true, category: false, costCode: true, needsCostCode: true }), false);
    assert.equal(startReady({ job: true, category: true, costCode: false, needsCostCode: true }), false);
    assert.equal(startReady({ job: true, category: true, costCode: true, needsCostCode: true, loading: true }), false);
    assert.equal(startReady({ job: true, category: true, costCode: true, needsCostCode: true }), true);
    assert.equal(startReady({ job: true, category: true, costCode: false, needsCostCode: false }), true);
  });
  it("lets the second job drop set the stop and save", () => {
    const started = jobDrop({
      weekSubmitted: false,
      taken: false,
      overlaps: false,
      ready: true,
      jobKey: "field:4",
      dropKey: "field:4",
      inMin: null,
      outMin: null,
      minute: 7 * 60,
      hasCategory: true,
    });
    assert.deepEqual(started, { kind: "set-start", minute: 7 * 60 });

    const stopped = jobDrop({
      weekSubmitted: false,
      taken: false,
      overlaps: false,
      ready: true,
      jobKey: "field:4",
      dropKey: "field:4",
      inMin: 7 * 60,
      outMin: null,
      minute: 8 * 60,
      hasCategory: true,
    });
    assert.notEqual(stopped.kind, "noop");
    assert.deepEqual(stopped, { kind: "set-stop", inMin: 7 * 60, outMin: 8 * 60, save: true });
  });

  it("refuses a different job on the stop and a drop that is not ready", () => {
    assert.equal(
      jobDrop({
        weekSubmitted: false,
        taken: false,
        overlaps: false,
        ready: true,
        jobKey: "field:4",
        dropKey: "field:9",
        inMin: 7 * 60,
        outMin: null,
        minute: 8 * 60,
        hasCategory: true,
      }).kind,
      "error",
    );
    assert.equal(
      jobDrop({
        weekSubmitted: false,
        taken: false,
        overlaps: false,
        ready: false,
        jobKey: "",
        dropKey: "field:4",
        inMin: null,
        outMin: null,
        minute: 7 * 60,
        hasCategory: false,
      }).kind,
      "need-setup",
    );
  });

  it("keeps later quarters as drop targets after the start is set", () => {
    assert.equal(tileDropEnabled({ taken: false, weekSubmitted: false, ready: false, inMin: 7 * 60 }), true);
    assert.equal(tileDropEnabled({ taken: false, weekSubmitted: false, ready: true, inMin: null }), true);
    assert.equal(tileDropEnabled({ taken: false, weekSubmitted: false, ready: false, inMin: null }), false);
    assert.equal(tileDropEnabled({ taken: true, weekSubmitted: false, ready: true, inMin: 7 * 60 }), false);
    assert.equal(tileDropEnabled({ taken: false, weekSubmitted: true, ready: true, inMin: 7 * 60 }), false);
  });

  it("sets the stop when the start tile is dragged onto a later quarter", () => {
    assert.deepEqual(
      moveTimeEnd({
        weekSubmitted: false,
        taken: false,
        overlaps: false,
        which: "in",
        inMin: 7 * 60,
        outMin: null,
        minute: 8 * 60,
        hasCategory: true,
      }),
      { kind: "set-stop", inMin: 7 * 60, outMin: 8 * 60, save: true },
    );
    assert.equal(
      moveTimeEnd({
        weekSubmitted: false,
        taken: false,
        overlaps: false,
        which: "in",
        inMin: 7 * 60,
        outMin: null,
        minute: 7 * 60,
        hasCategory: true,
      }).kind,
      "noop",
    );
    assert.deepEqual(
      moveTimeEnd({
        weekSubmitted: false,
        taken: false,
        overlaps: false,
        which: "out",
        inMin: 7 * 60,
        outMin: 8 * 60,
        minute: 9 * 60,
        hasCategory: true,
      }),
      { kind: "adjust", inMin: 7 * 60, outMin: 9 * 60 },
    );
  });

  it("does not lock the job list or ignore the stop drop in the sheet", () => {
    const src = readFileSync(join(import.meta.dirname, "../components/time-sheet.tsx"), "utf8");
    assert.match(src, /jobDrop\(/);
    assert.match(src, /tileDropEnabled\(/);
    assert.doesNotMatch(src, /if \(inMin != null && outMin == null\) return/);
    assert.doesNotMatch(src, /draggable=\{!weekSubmitted && !\(inMin != null && outMin == null\)\}/);
  });

  it("stretches start-time slots to fill the card, with a 12px-or-larger label", () => {
    const src = readFileSync(join(import.meta.dirname, "../components/time-sheet.tsx"), "utf8");
    assert.match(src, /const TIME_SLOT_GRID =\n  "mt-2 grid min-h-0 flex-1 grid-cols-4/);
    assert.match(src, /gridTemplateRows: `repeat\(\$\{dropHours\.length\}, minmax\(0, 1fr\)\)`/);
    assert.match(src, /\[container-type:size\]/);
    assert.match(src, /clamp\(0\.75rem,min\(4\.2cqw,7cqh\),0\.95rem\)/);
    assert.match(src, /START_HINT/);
    assert.match(src, /line-through/);
    assert.match(src, /time-slot-off/);
    assert.doesNotMatch(src, /opacity-40/);
    assert.doesNotMatch(src, /TIME_SLOT_STACK \+ " min-h-0 flex-1 overflow-y-auto"/);
    assert.doesNotMatch(src, /h-7 w-16/);
    assert.doesNotMatch(src, /h-10 w-20/);
    assert.doesNotMatch(src, /text-\[10px\]/);
  });

  it("offers TBD only when the job has no real codes", () => {
    assert.deepEqual(timeCodeChoices([real, tbd, archived]).map((c) => c.id), [1]);
    assert.deepEqual(timeCodeChoices([tbd, archived]).map((c) => c.id), [9]);
    assert.deepEqual(timeCodeChoices([]), []);
  });
});

describe("server cost code rule", () => {
  it("rejects time with no cost code when the job has codes", () => {
    assert.equal(checkTimeCostCode([real, tbd], null, false).ok, false);
    assert.equal(checkTimeCostCode([real, tbd], null, true).ok, false);
  });
  it("refuses TBD when real codes exist, even if asked for", () => {
    assert.equal(checkTimeCostCode([real, tbd], 9, true).ok, false);
  });
  it("accepts a real code", () => {
    assert.deepEqual(checkTimeCostCode([real, tbd], 1, false), { ok: true, useDefault: false });
  });
  it("rejects a code from another job", () => {
    assert.equal(checkTimeCostCode([real, tbd], 77, false).ok, false);
  });
  it("allows TBD on a job with no codes only when explicitly chosen", () => {
    assert.equal(checkTimeCostCode([tbd], null, false).ok, false);
    assert.deepEqual(checkTimeCostCode([tbd], null, true), { ok: true, useDefault: true });
    assert.deepEqual(checkTimeCostCode([tbd], 9, true), { ok: true, useDefault: true });
    assert.equal(checkTimeCostCode([tbd], 9, false).ok, false);
  });
});
