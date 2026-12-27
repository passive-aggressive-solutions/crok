import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_DEADZONE, applyDeadzone, deadzonedSticks, stickDirection } from "./deadzone.ts";
import { duplicateLineData, bumpedQty } from "./estimate.ts";
import { pressEdge, LONG_PRESS_MS, REPEAT_DELAY_MS, REPEAT_EVERY_MS } from "./edges.ts";
import { nextFocus, nextTabIndex, type FocusBox } from "./focus.ts";
import { DEFAULT_GAMEPAD_MAP, sanitizeGamepadMap } from "./map.ts";
import { chooseBack, effectFor, isDestructiveControl, type ControlFact } from "./safety.ts";
import { freshStepState, settleStep, stepGamepad, type PadFrame } from "./step.ts";
import { DEFAULT_GAMEPAD_PREFS, HOME_LAYOUT_WRITE_SQL, GAMEPAD_PREFS_WRITE_SQL, parseGamepadPrefs } from "./store.ts";

function frame(input: { down?: number[]; axes?: number[]; mapping?: string } = {}): PadFrame {
  const down = new Set(input.down ?? []);
  return {
    mapping: input.mapping ?? "standard",
    buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: down.has(i), value: down.has(i) ? 1 : 0 })),
    axes: input.axes ?? [0, 0, 0, 0],
  };
}

function grid(): FocusBox[] {
  const box = (id: string, x: number, y: number, row: string): FocusBox => ({ id, x, y, w: 40, h: 20, row });
  return [box("a", 0, 0, "1"), box("b", 80, 0, "1"), box("c", 0, 40, "2"), box("d", 80, 40, "2")];
}

describe("gamepad map", () => {
  it("uses the standard face, shoulder, trigger, and d-pad indexes", () => {
    assert.equal(DEFAULT_GAMEPAD_MAP.activate, 0);
    assert.equal(DEFAULT_GAMEPAD_MAP.back, 1);
    assert.equal(DEFAULT_GAMEPAD_MAP.addLine, 2);
    assert.equal(DEFAULT_GAMEPAD_MAP.partSearch, 3);
    assert.equal(DEFAULT_GAMEPAD_MAP.tabPrev, 4);
    assert.equal(DEFAULT_GAMEPAD_MAP.tabNext, 5);
    assert.equal(DEFAULT_GAMEPAD_MAP.qtyDown, 6);
    assert.equal(DEFAULT_GAMEPAD_MAP.qtyUp, 7);
    assert.equal(DEFAULT_GAMEPAD_MAP.focusUp, 12);
    assert.equal(DEFAULT_GAMEPAD_MAP.focusDown, 13);
    assert.equal(DEFAULT_GAMEPAD_MAP.focusLeft, 14);
    assert.equal(DEFAULT_GAMEPAD_MAP.focusRight, 15);
  });

  it("keeps the default when a saved button is missing or out of range", () => {
    const map = sanitizeGamepadMap({ activate: 5, back: 16, addLine: 1.5, partSearch: -1, qtyUp: "7" });
    assert.equal(map.activate, 5);
    assert.equal(map.back, DEFAULT_GAMEPAD_MAP.back);
    assert.equal(map.addLine, DEFAULT_GAMEPAD_MAP.addLine);
    assert.equal(map.partSearch, DEFAULT_GAMEPAD_MAP.partSearch);
    assert.equal(map.qtyUp, DEFAULT_GAMEPAD_MAP.qtyUp);
    assert.equal(map.focusDown, DEFAULT_GAMEPAD_MAP.focusDown);
  });

  it("stores the controller off unless the saved flag is true", () => {
    assert.equal(DEFAULT_GAMEPAD_PREFS.enabled, false);
    assert.equal(parseGamepadPrefs(null).enabled, false);
    assert.equal(parseGamepadPrefs({ enabled: "yes" }).enabled, false);
    assert.equal(parseGamepadPrefs({ enabled: 1 }).enabled, false);
    const on = parseGamepadPrefs({ enabled: true, map: { activate: 4 } });
    assert.equal(on.enabled, true);
    assert.equal(on.map.activate, 4);
    assert.equal(on.map.back, DEFAULT_GAMEPAD_MAP.back);
  });
});

describe("gamepad edges", () => {
  it("reports a press once, then a repeat only after the hold delay", () => {
    assert.equal(pressEdge({ wasDown: false, down: true, heldMs: 0, sinceFireMs: 0, longSent: false, repeat: true, defer: false }), "down");
    assert.equal(pressEdge({ wasDown: true, down: true, heldMs: REPEAT_DELAY_MS - 1, sinceFireMs: REPEAT_DELAY_MS - 1, longSent: false, repeat: true, defer: false }), null);
    assert.equal(pressEdge({ wasDown: true, down: true, heldMs: REPEAT_DELAY_MS, sinceFireMs: REPEAT_EVERY_MS, longSent: false, repeat: true, defer: false }), "repeat");
    assert.equal(pressEdge({ wasDown: true, down: false, heldMs: 10, sinceFireMs: 10, longSent: false, repeat: false, defer: false }), null);
  });

  it("waits to see if A is a short press or a long hold", () => {
    assert.equal(pressEdge({ wasDown: false, down: true, heldMs: 0, sinceFireMs: 0, longSent: false, repeat: false, defer: true }), null);
    assert.equal(pressEdge({ wasDown: true, down: false, heldMs: LONG_PRESS_MS - 1, sinceFireMs: 0, longSent: false, repeat: false, defer: true }), "release-short");
    assert.equal(pressEdge({ wasDown: true, down: true, heldMs: LONG_PRESS_MS, sinceFireMs: 0, longSent: false, repeat: false, defer: true }), "long");
    assert.equal(pressEdge({ wasDown: true, down: false, heldMs: LONG_PRESS_MS + 20, sinceFireMs: 0, longSent: true, repeat: false, defer: true }), null);
  });
});

describe("gamepad deadzone", () => {
  it("drops stick travel inside the zone and keeps the sign outside it", () => {
    assert.equal(applyDeadzone(0), 0);
    assert.equal(applyDeadzone(DEFAULT_DEADZONE - 0.01), 0);
    assert.equal(applyDeadzone(-(DEFAULT_DEADZONE - 0.01)), 0);
    assert.ok(applyDeadzone(DEFAULT_DEADZONE + 0.1) > 0);
    assert.ok(applyDeadzone(-1) < 0);
    assert.equal(applyDeadzone(1), 1);
    assert.equal(stickDirection(0.05, -0.05), null);
    assert.equal(stickDirection(0, -0.9), "up");
    assert.equal(stickDirection(0, 0.9), "down");
    assert.equal(stickDirection(-0.9, 0.1), "left");
    assert.equal(stickDirection(0.9, 0.1), "right");
    const sticks = deadzonedSticks([0.05, 0.9, -0.9, 0.05]);
    assert.equal(sticks.leftX, 0);
    assert.ok(sticks.leftY > 0);
    assert.ok(sticks.rightX < 0);
    assert.equal(sticks.rightY, 0);
  });
});

describe("gamepad step", () => {
  it("ignores a resting stick until a button is pressed", () => {
    const first = stepGamepad(freshStepState(), frame({ axes: [0, 0.95, 0, 0] }), 0, DEFAULT_GAMEPAD_MAP);
    assert.equal(first.state.armed, false);
    assert.deepEqual(first.actions, []);
    const armed = stepGamepad(first.state, frame({ down: [13] }), 20, DEFAULT_GAMEPAD_MAP);
    assert.equal(armed.state.armed, true);
    assert.equal(armed.actions[0]?.action, "focusDown");
    assert.equal(armed.actions[0]?.repeat, false);
  });

  it("repeats the d-pad on hold and moves from the left stick past the deadzone", () => {
    let state = stepGamepad(freshStepState(), frame({ down: [12] }), 0, DEFAULT_GAMEPAD_MAP).state;
    const early = stepGamepad(state, frame({ down: [12] }), REPEAT_DELAY_MS - 1, DEFAULT_GAMEPAD_MAP);
    assert.deepEqual(early.actions, []);
    const again = stepGamepad(early.state, frame({ down: [12] }), REPEAT_DELAY_MS, DEFAULT_GAMEPAD_MAP);
    assert.equal(again.actions[0]?.action, "focusUp");
    assert.equal(again.actions[0]?.repeat, true);
    state = again.state;
    const stick = stepGamepad(state, frame({ axes: [0.9, 0, 0, 0] }), REPEAT_DELAY_MS + 50, DEFAULT_GAMEPAD_MAP);
    assert.equal(stick.actions.some((action) => action.action === "focusRight"), true);
    const rest = stepGamepad(stick.state, frame({ axes: [0.05, 0, 0, 0] }), REPEAT_DELAY_MS + 80, DEFAULT_GAMEPAD_MAP);
    assert.equal(rest.actions.some((action) => action.action === "focusRight" || action.action === "focusLeft"), false);
  });

  it("fires A on release and a long hold once", () => {
    const held = stepGamepad(freshStepState(), frame({ down: [0] }), 0, DEFAULT_GAMEPAD_MAP);
    assert.deepEqual(held.actions, []);
    const short = stepGamepad(held.state, frame(), 100, DEFAULT_GAMEPAD_MAP);
    assert.deepEqual(short.actions.map((action) => action.action), ["activate"]);
    assert.equal(short.actions[0]?.long, false);
    const down = stepGamepad(freshStepState(), frame({ down: [0] }), 0, DEFAULT_GAMEPAD_MAP).state;
    const long = stepGamepad(down, frame({ down: [0] }), LONG_PRESS_MS, DEFAULT_GAMEPAD_MAP);
    assert.equal(long.actions[0]?.action, "activate");
    assert.equal(long.actions[0]?.long, true);
    const up = stepGamepad(long.state, frame(), LONG_PRESS_MS + 30, DEFAULT_GAMEPAD_MAP);
    assert.deepEqual(up.actions, []);
  });

  it("follows a remapped button and ignores a nonstandard mapping", () => {
    const map = sanitizeGamepadMap({ ...DEFAULT_GAMEPAD_MAP, activate: 1, back: 0 });
    const down = stepGamepad(freshStepState(), frame({ down: [1] }), 0, map).state;
    const up = stepGamepad(down, frame(), 40, map);
    assert.equal(up.actions[0]?.action, "activate");
    const other = stepGamepad(freshStepState(), frame({ down: [0], mapping: "" }), 0, DEFAULT_GAMEPAD_MAP);
    assert.equal(other.state.armed, false);
    assert.deepEqual(other.actions, []);
  });

  it("does not replay a button that was already held when the tab woke", () => {
    const armed = stepGamepad(freshStepState(), frame({ down: [15] }), 0, DEFAULT_GAMEPAD_MAP).state;
    const settled = settleStep(armed, frame({ down: [15] }), 5000);
    const next = stepGamepad(settled, frame({ down: [15] }), 5010, DEFAULT_GAMEPAD_MAP);
    assert.deepEqual(next.actions, []);
  });
});

describe("gamepad focus", () => {
  it("moves across a row and then to the next row", () => {
    const boxes = grid();
    assert.equal(nextFocus(boxes, null, "down"), "a");
    assert.equal(nextFocus(boxes, "a", "right"), "b");
    assert.equal(nextFocus(boxes, "b", "right"), "b");
    assert.equal(nextFocus(boxes, "b", "down"), "d");
    assert.equal(nextFocus(boxes, "a", "up"), "a");
    assert.equal(nextTabIndex(3, 0, 1), 1);
    assert.equal(nextTabIndex(3, 2, 1), 0);
    assert.equal(nextTabIndex(3, 0, -1), 2);
  });
});

describe("gamepad safety", () => {
  const blocked: ControlFact[] = [
    { name: "Delete line", testId: "", guard: "" },
    { name: "Import", testId: "", guard: "" },
    { name: "Restore volume", testId: "", guard: "" },
    { name: "Purge", testId: "", guard: "" },
    { name: "Clone", testId: "estimate-clone", guard: "" },
    { name: "Clone", testId: "estimate-clone-confirm", guard: "yes" },
    { name: "Type YES to clone", testId: "estimate-clone-yes", guard: "yes" },
    { name: "Use passkey", testId: "", guard: "step-up" },
    { name: "Confirm authenticator", testId: "", guard: "step-up" },
    { name: "Remove section", testId: "", guard: "yes" },
  ];

  it("does not activate delete, import, restore, purge, clone, or a step-up control", () => {
    for (const fact of blocked) {
      assert.equal(isDestructiveControl(fact), true, fact.name);
      assert.deepEqual(
        effectFor({ action: "activate", long: false, destructive: true, onLine: true, onDraftQty: false }),
        { type: "block" },
      );
    }
    assert.equal(isDestructiveControl({ name: "Restore Graphite (#1)", testId: "", guard: "" }), false);
    assert.deepEqual(
      effectFor({ action: "activate", long: false, destructive: false, onLine: false, onDraftQty: false }),
      { type: "click" },
    );
  });

  it("duplicates a row on a long press and still will not click delete", () => {
    assert.deepEqual(
      effectFor({ action: "activate", long: true, destructive: true, onLine: true, onDraftQty: false }),
      { type: "duplicate" },
    );
    assert.deepEqual(
      effectFor({ action: "qtyUp", long: false, destructive: true, onLine: true, onDraftQty: false }),
      { type: "qty", delta: 1, target: "line" },
    );
    assert.deepEqual(chooseBack([{ id: "go", name: "Clone" }, { id: "stop", name: "Cancel" }]), { kind: "click", id: "stop" });
    assert.deepEqual(chooseBack([{ id: "go", name: "Delete" }]), { kind: "escape" });
    assert.deepEqual(chooseBack([{ id: "go", name: "Import" }, { id: "leave", name: "Back" }]), { kind: "click", id: "leave" });
  });
});

describe("estimate pad actions", () => {
  it("steps quantity without going below zero and copies a line without deleting it", () => {
    assert.equal(bumpedQty(2, 1), 3);
    assert.equal(bumpedQty(0, -1), 0);
    assert.equal(bumpedQty(1.6, -1), 1);
    const copy = duplicateLineData("sample", {
      section: "Material",
      partNumber: "PN",
      description: "Widget",
      qty: 2,
      unit: "ea",
      unitCost: 4,
      estimateSectionId: null,
      shopHours: 0.25,
    });
    assert.equal(copy.ref, "sample");
    assert.equal(copy.description, "Widget");
    assert.equal(copy.qty, 2);
    assert.equal(copy.shopHours, 0.25);
    assert.ok(copy.editedHours.includes("shopHours"));
    assert.equal("delete" in copy, false);
  });
});

describe("gamepad prefs storage", () => {
  it("keeps the controller on the existing layout row", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`create table user_home_prefs (
      user_id text primary key,
      layout jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now()
    )`);
    const layout = { v: 2, widgets: [{ id: "weather", on: true }], settings: { notes: { text: "keep" } } };
    await db.query(`insert into user_home_prefs (user_id, layout) values ($1, $2::jsonb)`, ["pad-user", JSON.stringify(layout)]);
    const prefs = { enabled: true, map: { ...DEFAULT_GAMEPAD_MAP, activate: 5 } };
    await db.query(GAMEPAD_PREFS_WRITE_SQL, ["pad-user", JSON.stringify(layout), JSON.stringify(prefs)]);
    const stored = JSON.parse((await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout);
    assert.equal(stored.widgets[0].id, "weather");
    assert.equal(stored.settings.notes.text, "keep");
    assert.equal(parseGamepadPrefs(stored.gamepad).enabled, true);
    assert.equal(parseGamepadPrefs(stored.gamepad).map.activate, 5);
    const next = { v: 2, widgets: [{ id: "clock", on: false }], settings: {} };
    await db.query(HOME_LAYOUT_WRITE_SQL, ["pad-user", JSON.stringify(next)]);
    const again = JSON.parse((await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout);
    assert.equal(again.widgets[0].id, "clock");
    assert.equal(again.gamepad.map.activate, 5);
    assert.equal(again.gamepad.enabled, true);
    const absent = parseGamepadPrefs(null);
    assert.equal(absent.enabled, false);
    await db.close();
  });
});
