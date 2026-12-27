// Runs under the `test` glob; Node 22.18+ strips the .ts types on import.
import assert from "node:assert/strict";
import test from "node:test";
import { complementHours, contiguousRun, dropHoursFor, editShift, hourRuns, normalizeShifts, rangeHours, shiftLabel, shiftOrder } from "../src/lib/shift-hours.ts";

const day = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

test("day label ends at the hour after the last slot", () => {
  assert.equal(shiftLabel(day, "ampm"), "6 AM–6 PM");
  assert.equal(shiftLabel([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], "ampm"), "7 AM–6 PM");
});

test("night wraps midnight and is listed in shift order", () => {
  const night = complementHours(day);
  assert.deepEqual(night, [18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5]);
  assert.equal(shiftLabel(night, "ampm"), "6 PM–6 AM");
  assert.deepEqual(shiftOrder([0, 1, 23, 22]), [22, 23, 0, 1]);
});

test("old bug case: a set holding 6 PM plus morning hours no longer reads 6 PM–5 PM", () => {
  assert.equal(shiftLabel([18, ...day], "ampm"), "6 AM–7 PM");
});

test("runs and non-contiguous sets", () => {
  assert.deepEqual(hourRuns([1, 2, 5]), [{ start: 1, len: 2 }, { start: 5, len: 1 }]);
  assert.equal(contiguousRun([1, 2, 5]), null);
  assert.equal(shiftLabel([6, 7, 8, 13, 14], "ampm"), "6 AM–9 AM, 1 PM–3 PM");
  assert.equal(shiftLabel(Array.from({ length: 24 }, (_, h) => h), "ampm"), "All hours");
  assert.equal(shiftLabel([], "ampm"), "none");
  assert.equal(shiftLabel([22, 23, 0], "military"), "22:00–01:00");
});

test("normalize keeps both shifts as saved; missing night is day's complement", () => {
  assert.deepEqual(normalizeShifts(day, [0, 1]).night, [0, 1]);
  assert.deepEqual(normalizeShifts(day, []).night, complementHours(day));
  assert.deepEqual(normalizeShifts(day).night, complementHours(day));
  const odd = normalizeShifts([6, 7, 12], [20]);
  assert.equal(odd.contiguous, false);
  assert.deepEqual(odd.day, [6, 7, 12]);
  assert.deepEqual(odd.night, [20]);
});

test("editing one shift leaves the other alone", () => {
  const start = { day: rangeHours(5, 12), night: rangeHours(17, 12) };
  const d = editShift(start, "day", rangeHours(7, 8));
  assert.deepEqual(d.day, rangeHours(7, 8));
  assert.deepEqual(d.night, start.night);
  const n = editShift(start, "night", rangeHours(19, 10));
  assert.deepEqual(n.night, rangeHours(19, 10));
  assert.deepEqual(n.day, start.day);
  // Overlap and gaps are allowed: shifts are independent.
  const o = editShift(start, "night", rangeHours(15, 6));
  assert.deepEqual(o.day, start.day);
});

test("night wraps past midnight", () => {
  const night = shiftOrder([0, 1, 2, 3, 4, 22, 23]);
  assert.deepEqual(night, [22, 23, 0, 1, 2, 3, 4]);
  assert.equal(shiftLabel(night, "ampm"), "10 PM–5 AM");
  const n = normalizeShifts(rangeHours(6, 10), night);
  assert.equal(n.contiguous, true);
  assert.deepEqual(n.night, night);
  assert.deepEqual(dropHoursFor("night", n.day, n.night), night);
  assert.equal(dropHoursFor("all", n.day, n.night).length, 24);
  assert.deepEqual(dropHoursFor("day", n.day, n.night), rangeHours(6, 10));
});
