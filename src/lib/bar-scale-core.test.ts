import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  advanceBarScale,
  barFillPct,
  barScaleLabel,
  nextLowerScale,
  SCALE_STEP_DOWN_POLLS,
  smallestScaleFor,
  type BarScaleState,
} from "./bar-scale-core.ts";

/** Feed a series of readings, one poll each, and return the scale after every poll. */
function run(values: number[], start: BarScaleState | null = null): number[] {
  let s = start;
  const out: number[] = [];
  values.forEach((v, i) => {
    s = advanceBarScale(s, v, i + 1);
    out.push(s.scale);
  });
  return out;
}

describe("smallestScaleFor", () => {
  it("picks the smallest fixed scale that holds the value, boundaries inclusive", () => {
    assert.equal(smallestScaleFor(0), 1);
    assert.equal(smallestScaleFor(0.3), 1);
    assert.equal(smallestScaleFor(1), 1);
    assert.equal(smallestScaleFor(1.01), 5);
    assert.equal(smallestScaleFor(2), 5);
    assert.equal(smallestScaleFor(4), 5);
    assert.equal(smallestScaleFor(5), 5);
    assert.equal(smallestScaleFor(5.01), 10);
    assert.equal(smallestScaleFor(10), 10);
    assert.equal(smallestScaleFor(12), 20);
    assert.equal(smallestScaleFor(20), 20);
    assert.equal(smallestScaleFor(20.5), 50);
    assert.equal(smallestScaleFor(50), 50);
    assert.equal(smallestScaleFor(70), 100);
    assert.equal(smallestScaleFor(100), 100);
    assert.equal(smallestScaleFor(140), 100);
  });

  it("treats bad values as 0", () => {
    assert.equal(smallestScaleFor(Number.NaN), 1);
    assert.equal(smallestScaleFor(-3), 1);
    assert.equal(smallestScaleFor(Number.POSITIVE_INFINITY), 1);
  });
});

describe("nextLowerScale", () => {
  it("walks down the fixed steps and stops at 1", () => {
    assert.equal(nextLowerScale(100), 50);
    assert.equal(nextLowerScale(50), 20);
    assert.equal(nextLowerScale(20), 10);
    assert.equal(nextLowerScale(10), 5);
    assert.equal(nextLowerScale(5), 1);
    assert.equal(nextLowerScale(1), 1);
  });
});

describe("advanceBarScale", () => {
  it("starts on the smallest scale that holds the first reading", () => {
    assert.deepEqual(run([0.3]), [1]);
    assert.deepEqual(run([4]), [5]);
    assert.deepEqual(run([70]), [100]);
  });

  it("steps up immediately when the value passes the scale", () => {
    assert.deepEqual(run([0.3, 3, 12, 70]), [1, 5, 20, 100]);
  });

  it("steps down only after SCALE_STEP_DOWN_POLLS consecutive polls under the next-lower scale", () => {
    assert.equal(SCALE_STEP_DOWN_POLLS, 5);
    // On 0–10%, value 2 fits 0–5%: four polls hold, the fifth steps down.
    const scales = run([7, 2, 2, 2, 2, 2]);
    assert.deepEqual(scales, [10, 10, 10, 10, 10, 5]);
  });

  it("steps down one scale at a time, recounting after each step", () => {
    const scales = run([70, ...Array(15).fill(0.3)]);
    assert.deepEqual(scales, [100, ...Array(4).fill(100), ...Array(5).fill(50), ...Array(5).fill(20), 10]);
  });

  it("resets the dwell when the value climbs back above the next-lower scale", () => {
    // 7 is inside 0–10 and above 5, so it breaks the run of low polls.
    const scales = run([7, 2, 2, 2, 2, 7, 2, 2, 2, 2, 2]);
    assert.deepEqual(scales, [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 5]);
  });

  it("does not toggle when the value oscillates around a boundary (4.8/5.2/4.9/5.1%)", () => {
    const seq = [4.8, 5.2, 4.9, 5.1, 4.8, 5.2, 4.9, 5.1, 4.8, 5.2, 4.9, 5.1, 4.8, 5.2];
    const scales = run(seq);
    // One smart flip up to 0–10% when 5.2 first appears, then steady.
    assert.deepEqual(scales, [5, ...Array(seq.length - 1).fill(10)]);
    const changes = scales.filter((s, i) => i > 0 && s !== scales[i - 1]).length;
    assert.equal(changes, 1);
  });

  it("does not toggle around the other boundaries either", () => {
    for (const [lo, hi] of [[0.9, 1.1], [9.8, 10.2], [19.5, 20.5], [49, 51]]) {
      const seq = Array.from({ length: 20 }, (_, i) => (i % 2 ? hi : lo));
      const scales = run(seq, { scale: smallestScaleFor(hi), belowPolls: 0, lastPollId: 0 });
      assert.ok(scales.every((s) => s === smallestScaleFor(hi)), `${lo}/${hi}: ${scales.join(",")}`);
    }
  });

  it("ignores the same poll applied twice (re-render)", () => {
    let s = advanceBarScale(null, 7, 1);
    for (let i = 0; i < 3; i++) s = advanceBarScale(s, 2, 2);
    assert.equal(s.belowPolls, 1);
    assert.equal(s.scale, 10);
  });

  it("stays on 0–1% for tiny values", () => {
    assert.deepEqual(run([0.2, 0, 0.5, 1, 0.1, 0, 0, 0]), [1, 1, 1, 1, 1, 1, 1, 1]);
  });
});

describe("barFillPct / barScaleLabel", () => {
  it("scales the fill to the chosen scale", () => {
    assert.equal(barFillPct(0.3, 1), 30);
    assert.equal(barFillPct(2, 5), 40);
    assert.equal(barFillPct(4, 5), 80);
    assert.equal(barFillPct(12, 20), 60);
    assert.equal(barFillPct(70, 100), 70);
    assert.equal(barFillPct(5, 1), 100);
    assert.equal(barFillPct(Number.NaN, 5), 0);
  });

  it("labels the scale", () => {
    assert.equal(barScaleLabel(5), "0–5%");
    assert.equal(barScaleLabel(100), "0–100%");
  });
});
