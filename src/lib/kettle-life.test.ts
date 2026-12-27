import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  BLINK_GAP_MAX_MS,
  BLINK_GAP_MIN_MS,
  BLINK_HALF_MS,
  PUPIL_MAX,
  SLEEPY_AFTER_MS,
  aimPupils,
  asleepAfter,
  blinkClosed,
  blinkGapMs,
  canDriftAsleep,
  clampToEye,
  damp,
  facePose,
  glanceVector,
  kettleMotionEnabled,
  lidWithBlink,
  parseAnimateCache,
  pointerToPupil,
  resolveKettleFace,
  startBlinkClock,
  stepBlink,
} from "./kettle-life.ts";

function insideEye(p: { x: number; y: number }) {
  return Math.hypot(p.x / PUPIL_MAX.x, p.y / PUPIL_MAX.y) <= 1 + 1e-9;
}

test("pupils clamp to the eye ellipse", () => {
  assert.deepEqual(clampToEye(0, 0), { x: 0, y: 0 });
  assert.deepEqual(clampToEye(1, -1), { x: 1, y: -1 });
  assert.deepEqual(clampToEye(PUPIL_MAX.x, 0), { x: PUPIL_MAX.x, y: 0 });
  assert.deepEqual(clampToEye(PUPIL_MAX.x + 8, 0), { x: PUPIL_MAX.x, y: 0 });
  assert.deepEqual(clampToEye(-100, 0), { x: -PUPIL_MAX.x, y: 0 });
  assert.deepEqual(clampToEye(0, 40), { x: 0, y: PUPIL_MAX.y });
  const corner = clampToEye(PUPIL_MAX.x, PUPIL_MAX.y);
  assert.ok(corner.x < PUPIL_MAX.x && corner.y < PUPIL_MAX.y);
  assert.ok(Math.abs(Math.hypot(corner.x / PUPIL_MAX.x, corner.y / PUPIL_MAX.y) - 1) < 1e-9);
  assert.deepEqual(clampToEye(Number.NaN, 1), { x: 0, y: 0 });
  assert.deepEqual(clampToEye(1, Number.POSITIVE_INFINITY), { x: 0, y: 0 });
});

test("a glance aims at the target and stays inside the eye", () => {
  const kettle = { left: 0, top: 0, width: 100, height: 100 };
  const right = glanceVector(kettle, { x: 400, y: 50 });
  assert.deepEqual(right, { x: PUPIL_MAX.x, y: 0 });
  const up = glanceVector(kettle, { x: 50, y: -80 });
  assert.deepEqual(up, { x: 0, y: -PUPIL_MAX.y });
  const same = glanceVector(kettle, { x: 50, y: 50 });
  assert.deepEqual(same, { x: 0, y: 0 });
  const diagonal = glanceVector(kettle, { x: 400, y: 400 });
  assert.ok(diagonal.x > 0 && diagonal.y > 0);
  assert.ok(insideEye(diagonal));
  assert.ok(diagonal.x < PUPIL_MAX.x && diagonal.y < PUPIL_MAX.y);
});

test("pointer tracking clamps, and a dead box does not throw the pupil", () => {
  const svg = { left: 0, top: 0, width: 96, height: 96 };
  assert.deepEqual(pointerToPupil(svg, { x: 48, y: 58 }), { x: 0, y: 0 });
  const near = pointerToPupil(svg, { x: 58, y: 58 });
  assert.ok(near.x > 0 && near.x < PUPIL_MAX.x);
  assert.equal(near.y, 0);
  assert.deepEqual(pointerToPupil(svg, { x: 1000, y: 58 }), { x: PUPIL_MAX.x, y: 0 });
  assert.deepEqual(pointerToPupil({ left: 0, top: 0, width: 0, height: 96 }, { x: 10, y: 10 }), { x: 0, y: 0 });
});

test("smoothing steps toward the target and does not overshoot", () => {
  assert.equal(damp(0, 10, 0.2), 2);
  assert.equal(damp(2, 10, 1), 10);
  assert.equal(damp(0, 10, 0), 0);
  assert.equal(damp(0, 10, 4), 10);
  assert.equal(damp(Number.NaN, 4, 0.5), 4);
  assert.equal(damp(4, Number.NaN, 0.5), 4);
});

test("blinks are scheduled every 3 to 7 seconds", () => {
  assert.equal(BLINK_GAP_MIN_MS, 3_000);
  assert.equal(BLINK_GAP_MAX_MS, 7_000);
  assert.equal(blinkGapMs(0), 3_000);
  assert.equal(blinkGapMs(1), 7_000);
  assert.equal(blinkGapMs(0.25), 4_000);
  assert.equal(blinkGapMs(0.5), 5_000);
  assert.equal(blinkGapMs(-2), 3_000);
  assert.equal(blinkGapMs(3), 7_000);
  assert.equal(blinkGapMs(Number.NaN), 3_000);
  const clock = startBlinkClock(1_000, 0.25);
  assert.equal(clock.nextAt - 1_000, 4_000);
  assert.equal(clock.startedAt, null);
});

test("a blink closes and opens, then books the next gap", () => {
  assert.equal(blinkClosed(0), 0);
  assert.equal(blinkClosed(BLINK_HALF_MS / 2), 0.5);
  assert.equal(blinkClosed(BLINK_HALF_MS), 1);
  assert.ok(Math.abs(blinkClosed(BLINK_HALF_MS + BLINK_HALF_MS / 2) - 0.5) < 1e-9);
  assert.equal(blinkClosed(BLINK_HALF_MS * 2), 0);
  assert.equal(blinkClosed(BLINK_HALF_MS * 3), 0);

  let step = stepBlink(startBlinkClock(0, 0), 2_999, 0);
  assert.equal(step.closed, 0);
  assert.equal(step.state.startedAt, null);

  step = stepBlink(step.state, 3_000, 1);
  assert.equal(step.state.startedAt, 3_000);
  assert.equal(step.closed, 0);

  step = stepBlink(step.state, 3_000 + BLINK_HALF_MS, 1);
  assert.equal(step.closed, 1);
  assert.equal(step.state.startedAt, 3_000);

  step = stepBlink(step.state, 3_000 + BLINK_HALF_MS * 2, 0);
  assert.equal(step.closed, 0);
  assert.equal(step.state.startedAt, null);
  assert.equal(step.state.nextAt, 3_000 + BLINK_HALF_MS * 2 + BLINK_GAP_MIN_MS);
});

test("idle for two minutes sleeps, and activity or a busy kettle does not", () => {
  assert.equal(SLEEPY_AFTER_MS, 120_000);
  assert.equal(asleepAfter(SLEEPY_AFTER_MS - 1, true), false);
  assert.equal(asleepAfter(SLEEPY_AFTER_MS, true), true);
  assert.equal(asleepAfter(SLEEPY_AFTER_MS + 5_000, true), true);
  assert.equal(asleepAfter(SLEEPY_AFTER_MS, false), false);
  assert.equal(asleepAfter(Number.NaN, true), false);

  const idle = { view: "closed" as const, scripted: "idle" as const, nudgeShowing: false, hint: false, motion: true };
  assert.equal(canDriftAsleep(idle), true);
  assert.equal(canDriftAsleep({ ...idle, motion: false }), false);
  assert.equal(canDriftAsleep({ ...idle, view: "menu" }), false);
  assert.equal(canDriftAsleep({ ...idle, view: "tour" }), false);
  assert.equal(canDriftAsleep({ ...idle, scripted: "point" }), false);
  assert.equal(canDriftAsleep({ ...idle, nudgeShowing: true }), false);
  assert.equal(canDriftAsleep({ ...idle, hint: true }), false);

  const base = {
    view: "closed" as const,
    scripted: "idle" as const,
    waiting: false,
    nudgeMood: null,
    nudgeShowing: false,
    asleep: true,
    hint: false,
  };
  assert.equal(resolveKettleFace(base), "sleepy");
  assert.equal(resolveKettleFace({ ...base, asleep: false }), "idle");
  assert.equal(resolveKettleFace({ ...base, nudgeMood: "warning", nudgeShowing: true }), "warning");
  assert.equal(resolveKettleFace({ ...base, asleep: false, nudgeMood: "proud", nudgeShowing: true }), "proud");
  assert.equal(resolveKettleFace({ ...base, view: "tour", scripted: "point", waiting: true }), "steam");
  assert.equal(resolveKettleFace({ ...base, view: "tour", scripted: "celebrate", waiting: false }), "celebrate");
  assert.equal(resolveKettleFace({ ...base, scripted: "confused", nudgeMood: "warning", nudgeShowing: true }), "confused");
  assert.equal(resolveKettleFace({ ...base, hint: true }), "idle");
  assert.equal(resolveKettleFace({ ...base, view: "menu", asleep: false, asking: true }), "thinking");
  assert.equal(resolveKettleFace({ ...base, view: "tour", scripted: "point", waiting: false, asking: true }), "point");
});

test("reduced motion, the animate setting, and a hidden tab hold a static pose", () => {
  assert.equal(kettleMotionEnabled({ animate: true, reduced: false, hidden: false }), true);
  assert.equal(kettleMotionEnabled({ animate: true, reduced: true, hidden: false }), false);
  assert.equal(kettleMotionEnabled({ animate: false, reduced: false, hidden: false }), false);
  assert.equal(kettleMotionEnabled({ animate: true, reduced: false, hidden: true }), false);

  const dart = { x: PUPIL_MAX.x, y: PUPIL_MAX.y };
  const still = aimPupils({ motion: false, face: "idle", pointer: dart, glance: { x: 2, y: -2 } });
  assert.deepEqual(still.left, { x: 0, y: 0 });
  assert.deepEqual(still.right, { x: 0, y: 0 });
  assert.equal(still.lid, 0);
  assert.equal(lidWithBlink(0.64, 1, false), 0.64);
  assert.equal(lidWithBlink(0, 1, true), 1);
  assert.equal(lidWithBlink(0.64, 0, true), 0.64);

  const looking = aimPupils({ motion: true, face: "point", pointer: { x: 0, y: 0 }, glance: { x: PUPIL_MAX.x, y: 0 } });
  assert.deepEqual(looking.left, { x: PUPIL_MAX.x, y: 0 });

  const thinking = aimPupils({ motion: true, face: "thinking", pointer: { x: 0, y: 0 }, glance: dart });
  assert.ok(thinking.left.x > 0 && thinking.left.y < 0);
  assert.deepEqual(thinking.left, thinking.right);
  assert.ok(insideEye(thinking.left));
  assert.equal(facePose("thinking").track, false);

  const confused = aimPupils({ motion: false, face: "confused", pointer: null, glance: null });
  assert.ok(confused.left.x > confused.right.x);
  assert.ok(insideEye(confused.left) && insideEye(confused.right));

  const sleepy = aimPupils({ motion: true, face: "sleepy", pointer: dart, glance: dart });
  assert.ok(sleepy.left.y > 0);
  assert.ok(sleepy.lid > 0.5);
  assert.deepEqual(sleepy.left, sleepy.right);
});

test("the animate cache only accepts the on and off marks", () => {
  assert.equal(parseAnimateCache("1"), true);
  assert.equal(parseAnimateCache("0"), false);
  assert.equal(parseAnimateCache(null), null);
  assert.equal(parseAnimateCache("true"), null);
});

test("helper motion is migration 0165 and leaves 0156 and 0162 unused", () => {
  const root = join(import.meta.dirname, "..", "..");
  const sql = readFileSync(join(root, "migrations", "0165_helper_animate.sql"), "utf8");
  assert.match(sql, /add column if not exists animate boolean not null default true/i);
  assert.match(sql, /0156 is reserved/);
  assert.match(sql, /0162 is left unused/);
  const names = readdirSync(join(root, "migrations"));
  assert.equal(names.some((name) => name.startsWith("0156")), false);
  assert.equal(names.some((name) => name.startsWith("0162")), false);
  assert.ok(names.includes("0165_helper_animate.sql"));
});
