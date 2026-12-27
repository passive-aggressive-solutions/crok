/**
 * Weekend straight time was dropped on submit (offset > 4) and never counted as OT.
 * The phone still showed it. These lock the shared week totals.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { weekStartOf } from "./time-shop.ts";
import {
  deviceDayAllowed,
  displayedWeekPay,
  isWeekend,
  reviewWeekDays,
  statedDayHours,
  straightWeekAtypical,
  weekHasEnded,
  weekHoursTotal,
  weekLastDay,
  weekPayTotals,
  WEEK_STILL_OPEN,
  type PayLine,
} from "./time-week.ts";

const src = (rel: string) => readFileSync(join(import.meta.dirname, rel), "utf8");

/** Week of Monday 2026-10-12. Saturday is the 17th. */
const WEEK = "2026-10-12";

function weekday(hours: number, pay: "straight" | "ot" = "straight"): PayLine[] {
  const dates = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"];
  const lines: PayLine[] = [];
  let left = hours;
  for (const workDate of dates) {
    if (left <= 0) break;
    const take = Math.min(8, left);
    lines.push({ workDate, hours: take, pay });
    left -= take;
  }
  if (left > 0) lines.push({ workDate: "2026-10-16", hours: left, pay });
  return lines;
}

/** The bug: skip Sat/Sun straight hours, and do not add them to OT. */
function legacyDroppedWeekend(lines: PayLine[], weekStart: string) {
  const straight = lines.reduce((sum, row) => {
    const offset = Math.round((Date.parse(row.workDate) - Date.parse(weekStart)) / 86400000);
    return sum + (row.pay === "ot" || offset > 4 ? 0 : row.hours);
  }, 0);
  const ot = lines.reduce((sum, row) => sum + (row.pay === "ot" ? row.hours : 0), 0);
  return { straight, ot };
}

describe("week pay: the Saturday example", () => {
  // Sat 11:02 AM–12:32 PM is 90 minutes. Weekday straight is already 40, plus 2 hours marked OT.
  // The phone summed every straight row (41:30) and the 2 hours of OT.
  // The old save kept ST 40 / OT 2 and threw the Saturday away.
  const saturday: PayLine = { workDate: "2026-10-17", hours: (12 * 60 + 32 - (11 * 60 + 2)) / 60, pay: "straight" };
  const lines: PayLine[] = [...weekday(40), { workDate: "2026-10-16", hours: 2, pay: "ot" }, saturday];

  it("Saturday is 1.5 hours and the old save dropped it", () => {
    assert.equal(saturday.hours, 1.5);
    assert.equal(isWeekend(saturday.workDate), true);
    assert.deepEqual(legacyDroppedWeekend(lines, WEEK), { straight: 40, ot: 2 });
  });

  it("keeps every hour: over 40, weekend goes to OT (Weekend OT on)", () => {
    const pay = weekPayTotals(lines, { weekStart: WEEK, weekendOt: true });
    assert.deepEqual(pay, { straight: 40, ot: 3.5 });
    assert.equal(weekHoursTotal(pay), 43.5);
    const phone = {
      straight: lines.filter((r) => r.pay !== "ot").reduce((n, r) => n + r.hours, 0),
      ot: lines.filter((r) => r.pay === "ot").reduce((n, r) => n + r.hours, 0),
    };
    assert.equal(phone.straight, 41.5);
    assert.equal(phone.ot, 2);
    assert.equal(weekHoursTotal(pay), phone.straight + phone.ot);
  });

  it("by default the same Saturday still becomes OT because the week is past 40", () => {
    assert.deepEqual(weekPayTotals(lines, { weekStart: WEEK }), { straight: 40, ot: 3.5 });
    assert.deepEqual(weekPayTotals(lines, { weekStart: WEEK, weekendOt: false }), { straight: 40, ot: 3.5 });
  });
});

describe("week pay: under 40, over 40, Sunday", () => {
  it("34 weekday hours plus Saturday 1.5 is 35.5, not 34", () => {
    const lines: PayLine[] = [...weekday(34), { workDate: "2026-10-17", hours: 1.5, pay: "straight" }];
    const off = weekPayTotals(lines, { weekStart: WEEK });
    assert.deepEqual(off, { straight: 35.5, ot: 0 });
    assert.deepEqual(weekPayTotals(lines, { weekStart: WEEK, weekendOt: false }), off);
    assert.equal(weekHoursTotal(off), 35.5);
    const on = weekPayTotals(lines, { weekStart: WEEK, weekendOt: true });
    assert.deepEqual(on, { straight: 34, ot: 1.5 });
    assert.equal(weekHoursTotal(on), 35.5);
    assert.notEqual(weekHoursTotal(legacyDroppedWeekend(lines, WEEK)), 35.5);
  });

  it("weekday time past 40 moves to OT, and marked OT does not fill the 40", () => {
    assert.deepEqual(
      weekPayTotals([{ workDate: "2026-10-12", hours: 45, pay: "straight" }], { weekStart: WEEK }),
      { straight: 40, ot: 5 },
    );
    assert.deepEqual(
      weekPayTotals(
        [
          { workDate: "2026-10-12", hours: 38, pay: "straight" },
          { workDate: "2026-10-13", hours: 5, pay: "ot" },
        ],
        { weekStart: WEEK, weekendOt: false },
      ),
      { straight: 38, ot: 5 },
    );
  });

  it("Sunday is kept the same way as Saturday", () => {
    const lines: PayLine[] = [...weekday(8), { workDate: "2026-10-18", hours: 2, pay: "straight" }];
    assert.equal(weekHoursTotal(weekPayTotals(lines, { weekStart: WEEK, weekendOt: false })), 10);
    assert.deepEqual(weekPayTotals(lines, { weekStart: WEEK, weekendOt: true }), { straight: 8, ot: 2 });
    assert.equal(legacyDroppedWeekend(lines, WEEK).straight, 8);
  });
});

describe("supervisor view repairs a week that dropped weekend hours", () => {
  it("34 stored hours with a 1.5 Saturday in the lines shows 35.5", () => {
    const lines = [
      { work_date: "2026-10-12", hours: 34, pay: "straight" },
      { work_date: "2026-10-17", hours: 1.5, pay: "straight" },
    ];
    const off = displayedWeekPay({ straight: 34, ot: 0 }, JSON.stringify(lines), WEEK, false);
    assert.equal(weekHoursTotal(off), 35.5);
    assert.deepEqual(off, { straight: 35.5, ot: 0 });
    const on = displayedWeekPay({ straight: 34, ot: 0 }, lines, WEEK, true);
    assert.equal(weekHoursTotal(on), 35.5);
    assert.deepEqual(on, { straight: 34, ot: 1.5 });
  });

  it("the 41:30 example stored as ST 40 / OT 2 is repaired to 43.5", () => {
    const lines = [
      ...weekday(40).map((row) => ({ work_date: row.workDate, hours: row.hours, pay: row.pay })),
      { work_date: "2026-10-16", hours: 2, pay: "ot" },
      { work_date: "2026-10-17", hours: 1.5, pay: "straight" },
    ];
    const pay = displayedWeekPay({ straight: 40, ot: 2 }, lines, WEEK);
    assert.deepEqual(pay, { straight: 40, ot: 3.5 });
    assert.deepEqual(displayedWeekPay({ straight: 40, ot: 2 }, lines, WEEK, true), pay);
    assert.equal(weekHoursTotal(pay), 43.5);
  });

  it("a week whose stored total already matches the lines is not reclassified", () => {
    const lines = [{ work_date: "2026-10-17", hours: 1.5, pay: "straight" }];
    assert.deepEqual(displayedWeekPay({ straight: 1.5, ot: 0 }, lines, WEEK, true), { straight: 1.5, ot: 0 });
    assert.deepEqual(displayedWeekPay({ straight: 8, ot: 0 }, "[]", WEEK, true), { straight: 8, ot: 0 });
  });
});

describe("shop hours before OT", () => {
  it("a cap of 35 turns the last five of a 40-hour week into OT", () => {
    const lines = weekday(40);
    assert.deepEqual(weekPayTotals(lines, { weekStart: WEEK, weekHours: 35, dayHours: 8 }), { straight: 35, ot: 5 });
    assert.equal(statedDayHours({ weekStart: WEEK, dayHours: 8 }), 8);
    assert.equal(statedDayHours({ weekStart: WEEK }), null);
  });

  it("a repaired week uses the shop cap", () => {
    const lines = weekday(40).map((row) => ({ work_date: row.workDate, hours: row.hours, pay: row.pay }));
    assert.deepEqual(displayedWeekPay({ straight: 34, ot: 0 }, lines, WEEK, false, 35, 8), { straight: 35, ot: 5 });
  });

  it("Sunday is its own week start, and Monday stays Monday", () => {
    assert.equal(weekStartOf("2026-10-17", "Monday"), "2026-10-12");
    assert.equal(weekStartOf("2026-10-17", "Sunday"), "2026-10-11");
    assert.equal(weekStartOf("2026-10-18", "Sunday"), "2026-10-18");
    assert.equal(weekStartOf("2026-10-12", "Monday"), WEEK);
    const sun = weekStartOf("2026-10-17", "Sunday");
    assert.equal(weekStartOf(sun, "Sunday"), sun);
  });
});

describe("the phone, the submit and the supervisor share one function", () => {
  it("submit no longer skips offset > 4, and the screens call weekPayTotals", () => {
    const time = src("time.ts");
    assert.match(time, /weekPayTotals\(/);
    assert.match(time, /weekHours: Number\(rules\.weekHours\)/);
    assert.match(time, /dayHours: Number\(rules\.dayHours\)/);
    assert.match(time, /weekStartOf\(/);
    assert.doesNotMatch(time, /offset > 4/);
    assert.match(src("../components/time-mobile.tsx"), /weekPayTotals\(/);
    assert.match(src("../components/time-sheet.tsx"), /weekPayTotals\(/);
    assert.match(src("approvals-core.ts"), /displayedWeekPay\(/);
    assert.match(time, /weekHasEnded\(/);
    assert.match(time, /deviceDay/);
    assert.match(src("../components/time-week-review.tsx"), /week-review-st-total/);
    assert.doesNotMatch(src("../components/time-week-review.tsx"), /UTC/);
    assert.match(src("../components/time-sheet.tsx"), /TimeWeekReview/);
    assert.match(WEEK_STILL_OPEN, /device/);
    assert.doesNotMatch(WEEK_STILL_OPEN, /UTC/);
  });
});

describe("review columns and the end of the week", () => {
  const dates = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"];

  it("day columns add up to the week, and straight time that is not 40 is atypical", () => {
    const lines = [...weekday(48), { workDate: "2026-10-17", hours: 4, pay: "straight" }];
    const days = reviewWeekDays(lines, { weekStart: WEEK, weekHours: 40, weekendOt: false }, dates);
    const pay = weekPayTotals(lines, { weekStart: WEEK, weekHours: 40, weekendOt: false });
    const st = days.reduce((n, day) => n + day.st, 0);
    const ot = days.reduce((n, day) => n + day.ot, 0);
    assert.equal(Math.round(st * 100) / 100, pay.straight);
    assert.equal(Math.round(ot * 100) / 100, pay.ot);
    assert.equal(pay.straight, 40);
    assert.equal(straightWeekAtypical(17.25, 40), true);
    assert.equal(straightWeekAtypical(40, 40), false);
  });

  it("keeps weekend overtime on the weekend when that shop switch is on", () => {
    const lines = [...weekday(32), { workDate: "2026-10-17", hours: 8, pay: "straight" }];
    const off = reviewWeekDays(lines, { weekStart: WEEK, weekHours: 40, weekendOt: false }, dates);
    const on = reviewWeekDays(lines, { weekStart: WEEK, weekHours: 40, weekendOt: true }, dates);
    const saturday = (rows: { date: string; ot: number }[]) => rows.find((row) => row.date === "2026-10-17")!;
    assert.equal(saturday(off).ot, 0);
    assert.equal(saturday(on).ot, 8);
  });

  it("refuses a week until the device calendar is past the last day", () => {
    assert.equal(weekLastDay(WEEK), "2026-10-18");
    assert.equal(weekHasEnded(WEEK, "2026-10-18"), false);
    assert.equal(weekHasEnded(WEEK, "2026-10-19"), true);
    assert.equal(deviceDayAllowed("2026-10-19", "2026-10-18"), true);
    assert.equal(deviceDayAllowed("2026-10-20", "2026-10-18"), false);
  });
});
