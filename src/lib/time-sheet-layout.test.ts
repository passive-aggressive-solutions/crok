import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  TIME_SHEET_MIN,
  TIME_SHEET_NUDGE,
  TIME_SHEET_PANEL_IDS,
  defaultTimeSheetLayout,
  formatDayHours,
  moveTimeSheetPanel,
  nudgeTimeSheetPanel,
  placedUnderDay,
  presentTimeSheetLayout,
  readStoredTimeSheetLayout,
  rectsOverlap,
  resizeNudgeTimeSheetPanel,
  resizeTimeSheetPanel,
  timeSheetCanvasHeight,
  timeSheetLayoutKey,
  toggleTimeSheetPin,
  type TimeSheetLayout,
  type TimeSheetPanelId,
} from "./time-sheet-layout.ts";

const WIDTH = 1280;

function overlaps(layout: TimeSheetLayout): boolean {
  const ids = TIME_SHEET_PANEL_IDS;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (rectsOverlap(layout[ids[i]], layout[ids[j]])) return true;
    }
  }
  return false;
}

function underDay(layout: TimeSheetLayout): boolean {
  return (["jobs", "categories", "start"] as const).some((id) => placedUnderDay(layout[id], layout.day));
}

function inside(layout: TimeSheetLayout, width: number): boolean {
  return TIME_SHEET_PANEL_IDS.every((id) => {
    const box = layout[id];
    return box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.w >= TIME_SHEET_MIN[id].w && box.h >= TIME_SHEET_MIN[id].h;
  });
}

describe("timesheet panel layout", () => {
  it("starts as four boxes in one row", () => {
    const layout = defaultTimeSheetLayout(WIDTH);
    assert.deepEqual(TIME_SHEET_PANEL_IDS.map((id) => layout[id].y), [0, 0, 0, 0]);
    let cursor = 0;
    for (const id of TIME_SHEET_PANEL_IDS) {
      assert.equal(layout[id].x, cursor);
      assert.equal(layout[id].pinned, false);
      cursor += layout[id].w + 16;
    }
    assert.equal(overlaps(layout), false);
    assert.equal(underDay(layout), false);
    assert.equal(inside(layout, WIDTH), true);
    assert.deepEqual(presentTimeSheetLayout(layout, WIDTH, 0), layout);
  });

  it("remembers a layout per user and drops junk", () => {
    const layout = defaultTimeSheetLayout(WIDTH);
    layout.jobs = { ...layout.jobs, x: 40, y: 12, pinned: true };
    layout.start = { ...layout.start, w: 360, h: 500 };
    const raw = JSON.stringify(layout);
    const back = readStoredTimeSheetLayout(raw);
    assert.ok(back);
    assert.equal(back.jobs.x, 40);
    assert.equal(back.jobs.y, 12);
    assert.equal(back.jobs.pinned, true);
    assert.equal(back.start.w, 360);
    assert.equal(back.categories.pinned, false);
    assert.equal(timeSheetLayoutKey("user-1"), "crok.time.panels.v1:user-1");
    assert.equal(timeSheetLayoutKey("  "), "crok.time.panels.v1:this-browser");
    assert.equal(readStoredTimeSheetLayout(null), null);
    assert.equal(readStoredTimeSheetLayout("{"), null);
    assert.equal(readStoredTimeSheetLayout("[]"), null);
    assert.equal(readStoredTimeSheetLayout(JSON.stringify({ jobs: { x: "no" } })), null);
    const partial = readStoredTimeSheetLayout(JSON.stringify({ start: { x: 12, y: 4, w: 20, h: 10, pinned: true } }));
    assert.ok(partial);
    assert.equal(partial.start.x, 12);
    assert.equal(partial.start.pinned, true);
    assert.ok(partial.start.w >= TIME_SHEET_MIN.start.w);
    assert.equal(partial.jobs.pinned, false);
  });

  it("clamps a move inside the content area and stops on another box", () => {
    const layout = defaultTimeSheetLayout(WIDTH);
    const low = moveTimeSheetPanel(layout, "jobs", -80, -40, WIDTH);
    assert.equal(low.jobs.x, 0);
    assert.equal(low.jobs.y, 0);
    const edge = moveTimeSheetPanel(layout, "day", 4000, 0, WIDTH);
    assert.equal(edge.day.x + edge.day.w, WIDTH);
    assert.equal(overlaps(edge), false);
    assert.equal(inside(edge, WIDTH), true);
    const into = moveTimeSheetPanel(layout, "jobs", layout.categories.x, 0, WIDTH);
    assert.equal(overlaps(into), false);
    assert.ok(into.jobs.x + into.jobs.w <= layout.categories.x);
  });

  it("refuses a box under This day and a resize that would overlap", () => {
    const layout = defaultTimeSheetLayout(WIDTH);
    const under = moveTimeSheetPanel(layout, "categories", layout.day.x, layout.day.y + layout.day.h + 24, WIDTH);
    assert.equal(placedUnderDay(under.categories, under.day), false);
    assert.equal(overlaps(under), false);
    assert.equal(inside(under, WIDTH), true);
    const grown = resizeTimeSheetPanel(layout, "jobs", 2000, layout.jobs.h, WIDTH, 0);
    assert.equal(overlaps(grown), false);
    assert.ok(grown.jobs.x + grown.jobs.w <= layout.categories.x);
    assert.ok(grown.jobs.w < 2000);
  });

  it("lets This day grow with its entries and lengthen the page", () => {
    const layout = defaultTimeSheetLayout(WIDTH);
    const grown = presentTimeSheetLayout(layout, WIDTH, 2400);
    assert.ok(grown.day.h >= 2400);
    assert.equal(grown.jobs.y, 0);
    assert.equal(grown.categories.x, layout.categories.x);
    assert.equal(overlaps(grown), false);
    assert.equal(underDay(grown), false);
    assert.ok(timeSheetCanvasHeight(grown) >= 2400);
    const shrunk = resizeTimeSheetPanel(grown, "day", grown.day.w, 100, WIDTH, 2400);
    assert.ok(shrunk.day.h >= 2400);
  });

  it("repairs a stored box that sits under This day", () => {
    const bad = defaultTimeSheetLayout(WIDTH);
    bad.categories = { ...bad.categories, x: bad.day.x + 8, y: bad.day.y + bad.day.h + 12 };
    const fixed = presentTimeSheetLayout(bad, WIDTH, 0);
    assert.equal(placedUnderDay(fixed.categories, fixed.day), false);
    assert.equal(overlaps(fixed), false);
    assert.equal(inside(fixed, WIDTH), true);
  });

  it("locks a pinned panel against move, resize, and arrow keys", () => {
    const layout = toggleTimeSheetPin(defaultTimeSheetLayout(WIDTH), "start");
    assert.equal(layout.start.pinned, true);
    assert.equal(moveTimeSheetPanel(layout, "start", 10, 30, WIDTH), layout);
    assert.equal(resizeTimeSheetPanel(layout, "start", 400, 600, WIDTH, 0), layout);
    assert.equal(nudgeTimeSheetPanel(layout, "start", "ArrowRight", false, WIDTH), null);
    assert.equal(resizeNudgeTimeSheetPanel(layout, "start", "ArrowDown", true, WIDTH, 0), null);
    const again = toggleTimeSheetPin(layout, "start");
    assert.equal(again.start.pinned, false);
  });

  it("moves and resizes from the keyboard", () => {
    const layout = defaultTimeSheetLayout(WIDTH);
    const moved = nudgeTimeSheetPanel(layout, "day", "ArrowDown", false, WIDTH);
    assert.ok(moved);
    assert.equal(moved.day.y, layout.day.y + TIME_SHEET_NUDGE);
    assert.equal(moved.day.x, layout.day.x);
    const sized = resizeNudgeTimeSheetPanel(layout, "jobs", "ArrowRight", false, WIDTH, 0);
    assert.ok(sized);
    assert.equal(sized.jobs.w, layout.jobs.w + TIME_SHEET_NUDGE);
    assert.equal(nudgeTimeSheetPanel(layout, "jobs", "Enter", false, WIDTH), null);
    assert.equal(formatDayHours(6.45), "6.45");
    assert.equal(formatDayHours(6 + 27 / 60), "6.45");
    assert.equal(formatDayHours(0), "0.00");
    assert.equal(formatDayHours(Number.NaN), "0.00");
  });

  it("keeps the phone sheet on the old layout", () => {
    const sheet = readFileSync(new URL("../components/time-sheet.tsx", import.meta.url), "utf8");
    const board = readFileSync(new URL("../components/time-sheet-board.tsx", import.meta.url), "utf8");
    const mobile = readFileSync(new URL("../components/time-mobile.tsx", import.meta.url), "utf8");
    assert.match(sheet, /Reset layout/);
    assert.match(sheet, /useTimeSheetLayout/);
    assert.match(sheet, /TimeSheetBoard/);
    assert.match(board, /formatDayHours/);
    assert.match(board, /timeSheetLayoutKey/);
    assert.match(board, /Unpin/);
    assert.match(board, /PinOff/);
    assert.doesNotMatch(mobile, /time-sheet-board|timeSheetLayoutKey|Reset layout/);
    for (const id of ["jobs", "categories", "start", "day"] as TimeSheetPanelId[]) {
      assert.ok(TIME_SHEET_MIN[id].w > 0);
    }
  });
});
