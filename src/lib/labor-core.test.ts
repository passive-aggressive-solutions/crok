import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  allocationOnDay,
  assertRange,
  barColor,
  boardColumns,
  buildUtilization,
  buildVariance,
  canEditLabor,
  canEditLaborCapacity,
  crewKey,
  dayOver,
  DEFAULT_CAPACITY,
  heatTone,
  isNearBlack,
  isoWeekday,
  jobColor,
  duplicateAssignment,
  HEAT_CELL_MIN_PX,
  heatGridMinWidth,
  boardDefaultView,
  heatGrain,
  laborGrain,
  laborViewFrom,
  laborViewLabel,
  laborWindow,
  layoutBars,
  mondayOf,
  parseLaborView,
  utilDefaultView,
  viewWindow,
  rangesOverlap,
  parseAllocation,
  peopleForBoard,
  personLoad,
  PTO_BAR_COLOR,
  workdaysIn,
  type Capacity,
  type LaborPerson,
  type LaborSpan,
} from "./labor-core.ts";

const cap: Capacity = { ...DEFAULT_CAPACITY, weekdays: [...DEFAULT_CAPACITY.weekdays] };
const week = "2026-10-19"; // Monday
const sun = "2026-10-25";

function person(id: number, role: string, name = `P${id}`, title = ""): LaborPerson {
  return { employeeId: id, userId: `u${id}`, name, role, roleLabel: role, title };
}

function span(partial: Partial<LaborSpan> & Pick<LaborSpan, "id" | "employeeId" | "fieldJobId" | "start" | "end" | "allocationPct">): LaborSpan {
  return {
    jobNumber: `J${partial.fieldJobId}`,
    jobName: `Job ${partial.fieldJobId}`,
    costCodeId: null,
    costCode: "",
    costCodeActive: true,
    note: "",
    isTest: true,
    ...partial,
  };
}

describe("labor roles", () => {
  const no = { isOwner: false, isDeveloper: false };
  for (const role of ["owner", "admin", "Admin", "project_manager", "Project Manager", "project-manager", "pm", "supervisor", "Supervisor"]) {
    it(`${role} can edit assignments`, () => {
      assert.equal(canEditLabor({ role, ...no }), true);
    });
  }
  for (const role of ["estimator", "viewer", "employee", "it", "it_admin", "chief_estimator", "apprentice"]) {
    it(`${role} can view but not edit`, () => {
      assert.equal(canEditLabor({ role, ...no }), false);
    });
  }
  it("a shop owner seat can edit even with a viewer role", () => {
    assert.equal(canEditLabor({ role: "viewer", isOwner: true }), true);
  });
  it("capacity is owner and admin only", () => {
    assert.equal(canEditLaborCapacity({ role: "admin", ...no }), true);
    assert.equal(canEditLaborCapacity({ role: "owner", ...no }), true);
    assert.equal(canEditLaborCapacity({ role: "project_manager", ...no }), false);
    assert.equal(canEditLaborCapacity({ role: "supervisor", ...no }), false);
    assert.equal(canEditLaborCapacity({ role: "viewer", isOwner: true }), true);
  });
});

describe("labor dates and allocation", () => {
  it("counts Monday as 1 and Sunday as 7", () => {
    assert.equal(isoWeekday(week), 1);
    assert.equal(isoWeekday("2026-10-21"), 3);
    assert.equal(isoWeekday(sun), 7);
    assert.equal(mondayOf("2026-10-21"), week);
  });
  it("skips weekends by default", () => {
    assert.deepEqual(workdaysIn(week, sun, cap), ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23"]);
  });
  it("rejects a bad percent and an end before the start", () => {
    assert.throws(() => parseAllocation(0), /1 to 100/);
    assert.throws(() => parseAllocation(101), /1 to 100/);
    assert.throws(() => parseAllocation(50.5), /1 to 100/);
    assert.equal(parseAllocation(100), 100);
  });
});

describe("utilization math", () => {
  it("half allocation is half the person-days", () => {
    const people = [person(1, "estimator", "Jordan")];
    const spans = [span({ id: 1, employeeId: 1, fieldJobId: 4, start: week, end: "2026-10-23", allocationPct: 50 })];
    const load = personLoad(spans, 1, week, sun, cap);
    assert.equal(load.hours, 20);
    assert.equal(load.available, 40);
    assert.equal(load.pct, 50);
    const model = buildUtilization(people, spans, "2026-10-21", cap);
    assert.equal(model.thisPct, 50);
    assert.deepEqual(model.view, { unit: "week", weeks: 12 });
    assert.equal(model.weeks.length, 12);
    assert.equal(model.weeks[0]?.start, week);
    // One week at 50% is under half across the default 12 weeks, so they sit on the bench.
    assert.equal(model.bench.length, 1);
    assert.ok(model.bench[0].rangePct < 50);
  });

  it("a partial week only counts the overlapping workdays", () => {
    const spans = [span({ id: 1, employeeId: 1, fieldJobId: 1, start: "2026-10-21", end: "2026-10-23", allocationPct: 100 })];
    const load = personLoad(spans, 1, week, sun, cap);
    assert.equal(load.hours, 24);
    assert.equal(load.available, 40);
    assert.equal(load.pct, 60);
  });

  it("weekends add no hours", () => {
    const spans = [span({ id: 1, employeeId: 1, fieldJobId: 1, start: "2026-10-24", end: sun, allocationPct: 100 })];
    const load = personLoad(spans, 1, week, sun, cap);
    assert.equal(load.hours, 0);
    assert.equal(workdaysIn("2026-10-24", sun, cap).length, 0);
  });

  it("overlaps add and flag a day over 100", () => {
    const spans = [
      span({ id: 1, employeeId: 1, fieldJobId: 1, start: week, end: "2026-10-23", allocationPct: 60 }),
      span({ id: 2, employeeId: 1, fieldJobId: 3, start: week, end: "2026-10-23", allocationPct: 60 }),
    ];
    assert.equal(allocationOnDay(spans, 1, "2026-10-21"), 120);
    assert.equal(dayOver(spans, 1, "2026-10-21"), true);
    assert.equal(dayOver(spans, 1, "2026-10-24"), false);
    const load = personLoad(spans, 1, week, sun, cap);
    assert.equal(load.hours, 48);
    assert.equal(load.pct, 120);
    const model = buildUtilization([person(1, "viewer", "Casey")], spans, "2026-10-21", cap);
    assert.equal(model.thisPct, 120);
    assert.equal(heatTone(120), "over");
    const cell = model.cells.find((c) => c.weekStart === week);
    assert.equal(cell?.pct, 120);
  });

  it("unassigned people stay in the company percent and on the bench", () => {
    const people = [person(1, "viewer", "Casey"), person(2, "it", "Sam"), person(3, "owner", "Avery")];
    const full = laborWindow("2026-10-21", 3);
    const spans = [
      span({ id: 1, employeeId: 1, fieldJobId: 1, start: full.start, end: full.end, allocationPct: 100 }),
      span({ id: 2, employeeId: 3, fieldJobId: 5, start: week, end: addDays(week, 14), allocationPct: 25 }),
    ];
    const model = buildUtilization(people, spans, "2026-10-21", cap);
    // Casey 40h, Avery 10h, Sam 0. Available 3 * 40 = 120. 50/120 = 41.7%.
    assert.equal(model.thisPct, 41.7);
    assert.ok(model.bench.some((p) => p.name === "Sam" && p.thisPct === 0));
    assert.ok(model.bench.some((p) => p.name === "Avery" && p.thisPct === 25));
    assert.equal(model.bench.some((p) => p.name === "Casey"), false);
    const it = model.cells.find((c) => c.label === "it" && c.weekStart === week);
    assert.equal(it?.pct, 0);
    assert.equal(heatTone(0), "empty");
  });

  it("keeps the signed-in person when a role filter would hide them", () => {
    const people = [person(1, "estimator", "Jordan"), person(2, "it", "Sam")];
    const shown = peopleForBoard(people, crewKey(people[0]), 2);
    assert.deepEqual(shown.map((p) => p.employeeId).sort(), [1, 2]);
    assert.deepEqual(peopleForBoard(people, crewKey(people[0]), null).map((p) => p.name), ["Jordan"]);
  });
});

describe("planned versus actual", () => {
  it("joins clocked hours and flags the two misses", () => {
    const people = [person(1, "viewer", "Casey"), person(2, "project_manager", "Harper"), person(3, "estimator", "Jordan")];
    const spans = [
      span({ id: 1, employeeId: 1, fieldJobId: 1, start: week, end: "2026-10-23", allocationPct: 100 }),
      span({ id: 2, employeeId: 2, fieldJobId: 2, start: week, end: "2026-10-23", allocationPct: 100 }),
    ];
    const clocks = [
      { userId: "u1", fieldJobId: 1, workDate: "2026-10-20", hours: 8 },
      { userId: "u1", fieldJobId: 1, workDate: "2026-10-21", hours: 8 },
      { userId: "u1", fieldJobId: 1, workDate: "2026-10-24", hours: 6 },
      { userId: "u3", fieldJobId: 9, workDate: "2026-10-21", hours: 5 },
    ];
    const jobs = [
      { id: 1, number: "2026-0001", name: "Cedar" },
      { id: 2, number: "2026-0002", name: "Millhouse" },
      { id: 9, number: "2026-0009", name: "Stonebridge" },
    ];
    const model = buildVariance(people, spans, clocks, jobs, week, sun, cap);
    const casey = model.people.find((r) => r.label === "Casey")!;
    assert.equal(casey.planned, 40);
    assert.equal(casey.actual, 22);
    assert.equal(casey.variance, -18);
    assert.equal(casey.bookedNotClocked, false);
    assert.equal(casey.clockedNotBooked, false);
    const harper = model.people.find((r) => r.label === "Harper")!;
    assert.equal(harper.planned, 40);
    assert.equal(harper.actual, 0);
    assert.equal(harper.bookedNotClocked, true);
    const jordan = model.people.find((r) => r.label === "Jordan")!;
    assert.equal(jordan.planned, 0);
    assert.equal(jordan.actual, 5);
    assert.equal(jordan.clockedNotBooked, true);
    const cedar = model.jobs.find((r) => r.label.includes("Cedar"))!;
    assert.equal(cedar.planned, 40);
    assert.equal(cedar.actual, 22);
    const mill = model.jobs.find((r) => r.label.includes("Millhouse"))!;
    assert.equal(mill.bookedNotClocked, true);
    const stone = model.jobs.find((r) => r.label.includes("Stonebridge"))!;
    assert.equal(stone.clockedNotBooked, true);
    assert.equal(stone.planned, 0);
  });
});

describe("board layout", () => {
  it("stacks an overlap and leaves a gap with no bar", () => {
    const spans = [
      span({ id: 1, employeeId: 1, fieldJobId: 1, start: week, end: "2026-10-21", allocationPct: 100, jobNumber: "2026-0001", jobName: "Cedar" }),
      span({ id: 2, employeeId: 1, fieldJobId: 3, start: "2026-10-21", end: "2026-10-23", allocationPct: 80, jobNumber: "2026-0004", jobName: "Westfork" }),
    ];
    const columns = boardColumns(week, sun, "day");
    assert.equal(columns.length, 7);
    const bars = layoutBars(spans, columns, null);
    const wed = bars.filter((b) => b.start <= "2026-10-21" && b.end >= "2026-10-21");
    assert.equal(wed.length, 2);
    assert.equal(new Set(wed.map((b) => b.lane)).size, 2);
    const friday = bars.filter((b) => b.start <= "2026-10-23" && b.end >= "2026-10-23");
    assert.equal(friday.length, 1);
    assert.equal(friday[0].jobNumber, "2026-0004");
  });

  it("draws approved PTO in black and never paints a job black", () => {
    const columns = boardColumns(week, sun, "day");
    const bars = layoutBars([
      span({ id: -4, employeeId: 1, fieldJobId: 0, start: week, end: "2026-10-21", allocationPct: 0, jobNumber: "PTO", jobName: "Vacation", pto: true }),
    ], columns, 9);
    assert.equal(bars.length, 1);
    assert.equal(bars[0].pto, true);
    assert.equal(barColor(bars[0]), PTO_BAR_COLOR);
    assert.equal(isNearBlack(PTO_BAR_COLOR), true);
    for (let id = -30; id < 80; id += 1) {
      assert.equal(isNearBlack(jobColor(id)), false, String(id));
      assert.equal(isNearBlack(barColor({ fieldJobId: id })), false);
    }
    assert.equal(isNearBlack("#111111"), true);
    assert.equal(isNearBlack("#000000"), true);
    assert.equal(isNearBlack(barColor(bars[0], true)), false);
    assert.notEqual(barColor(bars[0], true), PTO_BAR_COLOR);
    assert.equal(isNearBlack(barColor({ fieldJobId: 4 }, true)), false);
    const load = personLoad([
      span({ id: -4, employeeId: 1, fieldJobId: 0, start: week, end: sun, allocationPct: 100, pto: true }),
    ], 1, week, sun, DEFAULT_CAPACITY);
    assert.equal(load.hours, 0);
  });
});

describe("duplicate assignments", () => {
  const base = { employeeId: 1, fieldJobId: 10, start: "2026-10-19", end: "2026-10-23" };
  const existing = [{ id: 1, ...base }];

  it("treats a shared day as an overlap and the next day as clear", () => {
    assert.equal(rangesOverlap("2026-10-19", "2026-10-23", "2026-10-23", "2026-10-25"), true);
    assert.equal(rangesOverlap("2026-10-19", "2026-10-23", "2026-10-24", "2026-10-25"), false);
  });

  it("refuses the same person and job when the dates overlap, and allows a different job", () => {
    assert.equal(duplicateAssignment(existing, { ...base }), true);
    assert.equal(duplicateAssignment(existing, { id: 1, ...base }), false);
    assert.equal(duplicateAssignment(existing, { ...base, start: "2026-10-23", end: "2026-10-24" }), true);
    assert.equal(duplicateAssignment(existing, { ...base, start: "2026-10-26", end: "2026-10-30" }), false);
    assert.equal(duplicateAssignment(existing, { ...base, fieldJobId: 11 }), false);
    assert.equal(duplicateAssignment(existing, { ...base, employeeId: 2 }), false);
  });
});

describe("labor view range", () => {
  it("keeps 2 to 12 weeks, adds the month ranges, and leaves the old defaults", () => {
    assert.deepEqual(boardDefaultView(), { unit: "week", weeks: 4 });
    assert.deepEqual(utilDefaultView(), { unit: "week", weeks: 12 });
    assert.equal(parseLaborView(null), null);
    assert.equal(parseLaborView("nope"), null);
    assert.equal(parseLaborView("1w"), null);
    assert.equal(parseLaborView("13w"), null);
    assert.equal(parseLaborView("4m"), null);
    assert.deepEqual(parseLaborView("4w"), { unit: "week", weeks: 4 });
    assert.deepEqual(parseLaborView("12 wk"), { unit: "week", weeks: 12 });
    assert.deepEqual(parseLaborView("3m"), { unit: "month", months: 3 });
    assert.deepEqual(parseLaborView("12 mo"), { unit: "month", months: 12 });
    assert.deepEqual(laborViewFrom({}), utilDefaultView());
    assert.deepEqual(laborViewFrom({ weeks: 2 }), { unit: "week", weeks: 2 });
    assert.throws(() => laborViewFrom({ weeks: 4, months: 3 }), /weeks or months/);
    assert.throws(() => laborViewFrom({ weeks: 1 }), /2 to 12/);
    assert.throws(() => laborViewFrom({ months: 4 }), /3, 6, 9, or 12/);
    assert.equal(laborGrain(3), "week");
    assert.equal(laborGrain(6), "month");
    assert.equal(heatGrain({ unit: "week", weeks: 12 }), "week");
    assert.equal(heatGrain({ unit: "month", months: 3 }), "week");
    assert.equal(heatGrain({ unit: "month", months: 12 }), "month");
    assert.equal(laborViewLabel(boardDefaultView()), "4 weeks");
    assert.equal(laborViewLabel({ unit: "month", months: 9 }), "9 months");
  });

  it("keeps a week range on Monday and a day or week column", () => {
    const four = viewWindow("2026-10-21", { unit: "week", weeks: 4 });
    assert.equal(four.start, week);
    assert.equal(four.end, addDays(week, 4 * 7 - 1));
    assert.equal(boardColumns(four.start, four.end, "day").length, 28);
    assert.equal(boardColumns(four.start, four.end, "week").length, 4);
    const twelve = viewWindow("2026-10-22", utilDefaultView());
    assert.equal(boardColumns(twelve.start, twelve.end, "week").length, 12);
    const two = buildUtilization([], [], "2026-10-21", cap, { unit: "week", weeks: 2 });
    assert.equal(two.weeks.length, 2);
    assert.equal(two.grain, "week");
  });

  it("opens on the month that contains today and stays inside 400 days", () => {
    const three = laborWindow("2026-10-22", 3);
    assert.equal(three.start, "2026-10-01");
    assert.equal(three.end, "2026-12-31");
    const year = laborWindow("2026-10-22", 12);
    assert.equal(year.start, "2026-10-01");
    assert.equal(year.end, "2027-09-30");
    assert.doesNotThrow(() => assertRange(year.start, year.end));
    const leap = laborWindow("2024-03-01", 12);
    assert.equal(leap.end, "2025-02-28");
    assert.doesNotThrow(() => assertRange(leap.start, leap.end));
    assert.equal(laborWindow("2023-03-01", 12).end, "2024-02-29");
  });

  it("buckets 3 months by week and longer ranges by month", () => {
    const three = laborWindow("2026-10-22", 3);
    const weeks = boardColumns(three.start, three.end, laborGrain(3));
    assert.ok(weeks.length >= 13 && weeks.length <= 15, `week columns ${weeks.length}`);
    assert.equal(weeks[0].start, "2026-10-01");
    assert.equal(weeks[weeks.length - 1].end, "2026-12-31");
    for (const months of [6, 9, 12] as const) {
      const window = laborWindow("2026-10-22", months);
      const cols = boardColumns(window.start, window.end, laborGrain(months));
      assert.equal(cols.length, months);
      assert.equal(cols[0].start, "2026-10-01");
      assert.equal(cols[months - 1].end, window.end);
    }
  });

  it("keeps the bench on people under half for the selected range", () => {
    const people = [person(1, "viewer", "Casey"), person(2, "it", "Sam"), person(3, "estimator", "Jordan")];
    const full = laborWindow("2026-10-21", 12);
    const spans = [
      span({ id: 1, employeeId: 1, fieldJobId: 1, start: full.start, end: full.end, allocationPct: 100 }),
      span({ id: 2, employeeId: 3, fieldJobId: 2, start: full.start, end: full.end, allocationPct: 40 }),
    ];
    const model = buildUtilization(people, spans, "2026-10-21", cap, { unit: "month", months: 3 });
    assert.deepEqual(model.view, { unit: "month", months: 3 });
    assert.equal(model.grain, "week");
    assert.equal(model.weeks.length, boardColumns(laborWindow("2026-10-21", 3).start, laborWindow("2026-10-21", 3).end, "week").length);
    assert.equal(model.bench.some((p) => p.name === "Casey"), false);
    assert.equal(model.people.find((p) => p.name === "Casey")?.rangePct, 100);
    const jordan = model.bench.find((p) => p.name === "Jordan");
    assert.ok(jordan);
    assert.equal(jordan.rangePct, 40);
    const sam = model.bench.find((p) => p.name === "Sam");
    assert.ok(sam);
    assert.equal(sam.rangePct, 0);
    assert.ok(model.bench[0].rangePct <= model.bench[1].rangePct);
    const year = buildUtilization(people, spans, "2026-10-21", cap, { unit: "month", months: 12 });
    assert.deepEqual(year.view, { unit: "month", months: 12 });
    assert.equal(year.grain, "month");
    assert.equal(year.weeks.length, 12);
    assert.equal(year.bench.some((p) => p.name === "Casey"), false);
    assert.equal(year.bench.some((p) => p.name === "Jordan"), true);
    // Exactly half across the range stays off the bench. The line is under 50%.
    const six = laborWindow("2026-10-21", 6);
    const half = buildUtilization(
      [person(4, "viewer", "Riley")],
      [span({ id: 9, employeeId: 4, fieldJobId: 1, start: six.start, end: six.end, allocationPct: 50 })],
      "2026-10-21",
      cap,
      { unit: "month", months: 6 },
    );
    assert.equal(half.grain, "month");
    assert.equal(half.weeks.length, 6);
    assert.equal(half.bench.length, 0);
    assert.equal(half.people[0].rangePct, 50);
    const two = viewWindow("2026-10-21", { unit: "week", weeks: 2 });
    const busy = [span({ id: 8, employeeId: 1, fieldJobId: 1, start: two.start, end: two.end, allocationPct: 100 })];
    const short = buildUtilization([person(1, "viewer", "Casey")], busy, "2026-10-21", cap, { unit: "week", weeks: 2 });
    assert.equal(short.bench.length, 0);
    assert.equal(short.people[0].rangePct, 100);
    const stretched = buildUtilization([person(1, "viewer", "Casey")], busy, "2026-10-21", cap, { unit: "week", weeks: 12 });
    assert.equal(stretched.bench.length, 1);
    assert.ok(stretched.people[0].rangePct < 50);
  });
});

describe("heat map width", () => {
  it("keeps each week cell at least 40px so a phone can scroll", () => {
    assert.equal(HEAT_CELL_MIN_PX, 40);
    assert.equal(heatGridMinWidth(12), 112 + 12 * 40);
    assert.ok(heatGridMinWidth(12) > 390);
    assert.equal(heatGridMinWidth(0), 112);
  });
});
