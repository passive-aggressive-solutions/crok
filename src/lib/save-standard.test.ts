import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  TEXT_DEBOUNCE_MS,
  AutoSaveController,
  canCommitSave,
  createShortcutStack,
  debounceDelay,
  isSaveShortcut,
  phaseFromFlags,
  allowAcceptNavigation,
  consumeAcceptNavigationBypass,
  resetUnsavedFlags,
  saveStatusText,
  setUnsavedFlag,
  shouldBlockNavigation,
  unsavedActive,
  valuesEqual,
} from "./save-standard.ts";

function manualClock() {
  const queued: Array<{ fn: () => void; ms: number }> = [];
  const schedule = (fn: () => void, ms: number) => {
    const row = { fn, ms };
    queued.push(row);
    return () => {
      const i = queued.indexOf(row);
      if (i >= 0) queued.splice(i, 1);
    };
  };
  return {
    schedule,
    queued,
    fireNext() {
      const row = queued.shift();
      row?.fn();
    },
  };
}

describe("useAutoSave timing", () => {
  it("waits 800ms for text and saves on the next tick for a toggle", () => {
    assert.equal(debounceDelay("text"), TEXT_DEBOUNCE_MS);
    assert.equal(TEXT_DEBOUNCE_MS, 800);
    assert.equal(debounceDelay("instant"), 0);
    assert.equal(debounceDelay("text", 200), 200);
  });

  it("saves a text edit after the debounce and reports Saved", async () => {
    const clock = manualClock();
    let writes = 0;
    const c = new AutoSaveController<string>(clock.schedule);
    c.sync({ value: "roof", saved: "", save: async () => { writes += 1; }, mode: "text" });
    assert.equal(c.phase, "idle");
    assert.equal(clock.queued.length, 1);
    assert.equal(clock.queued[0].ms, 800);
    clock.fireNext();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(writes, 1);
    assert.equal(c.phase, "saved");
    assert.equal(saveStatusText(c.phase), "Saved");
  });

  it("collapses keystrokes into one save", async () => {
    const clock = manualClock();
    const seen: string[] = [];
    const c = new AutoSaveController<string>(clock.schedule);
    const save = async (v: string) => { seen.push(v); };
    c.sync({ value: "r", saved: "", save, mode: "text" });
    c.sync({ value: "ro", saved: "", save, mode: "text" });
    c.sync({ value: "roof", saved: "", save, mode: "text" });
    assert.equal(clock.queued.length, 1);
    clock.fireNext();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(seen, ["roof"]);
  });

  it("flushes on blur without waiting", async () => {
    const clock = manualClock();
    let writes = 0;
    const c = new AutoSaveController<string>(clock.schedule);
    const save = async () => { writes += 1; };
    c.sync({ value: "note", saved: "", save, mode: "text" });
    c.flush({ value: "note", saved: "", save });
    assert.equal(clock.queued.length, 0);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(writes, 1);
  });

  it("does not save when nothing changed", () => {
    const clock = manualClock();
    const c = new AutoSaveController<string>(clock.schedule);
    c.sync({ value: "same", saved: "same", save: async () => { throw new Error("nope"); }, mode: "instant" });
    c.flush({ value: "same", saved: "same", save: async () => { throw new Error("nope"); } });
    assert.equal(clock.queued.length, 0);
    assert.equal(c.phase, "idle");
  });

  it("ignores a slow response after a newer edit and retries the latest", async () => {
    const clock = manualClock();
    let release: (v?: unknown) => void = () => {};
    const c = new AutoSaveController<string>(clock.schedule);
    const slow = () => new Promise((resolve) => { release = resolve; });
    c.sync({ value: "a", saved: "", save: slow, mode: "instant" });
    clock.fireNext();
    await Promise.resolve();
    assert.equal(c.phase, "saving");
    c.sync({ value: "ab", saved: "", save: async () => {}, mode: "instant" });
    release();
    await Promise.resolve();
    await Promise.resolve();
    assert.notEqual(c.phase, "saved");
    clock.fireNext();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(c.phase, "saved");

    c.sync({ value: "abc", saved: "ab", save: async () => { throw new Error("offline"); }, mode: "instant" });
    clock.fireNext();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(c.phase, "error");
    assert.equal(saveStatusText(c.phase), "Couldn't save – Retry");
    assert.equal(c.error, "offline");
    c.retry("abc", async () => {});
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(c.phase, "saved");
  });

  it("compares objects by value", () => {
    assert.equal(valuesEqual({ a: 1 }, { a: 1 }), true);
    assert.equal(valuesEqual({ a: 1 }, { a: 2 }), false);
    assert.equal(valuesEqual("x", "x"), true);
  });
});

describe("useDirtyForm and StickySaveBar", () => {
  it("keeps Save dimmed until the form is dirty and valid", () => {
    assert.equal(canCommitSave({ dirty: false }), false);
    assert.equal(canCommitSave({ dirty: true, pending: true }), false);
    assert.equal(canCommitSave({ dirty: true, valid: false }), false);
    assert.equal(canCommitSave({ dirty: true }), true);
  });

  it("treats Ctrl+S and Cmd+S as save, and lets the newest editor win", () => {
    assert.equal(isSaveShortcut({ key: "s", ctrlKey: true }), true);
    assert.equal(isSaveShortcut({ key: "s", metaKey: true }), true);
    assert.equal(isSaveShortcut({ key: "S", metaKey: true }), true);
    assert.equal(isSaveShortcut({ key: "s", altKey: true, ctrlKey: true }), false);
    assert.equal(isSaveShortcut({ key: "k", metaKey: true }), false);

    const stack = createShortcutStack();
    const hits: string[] = [];
    const popPage = stack.push(() => hits.push("page"));
    const popLine = stack.push(() => hits.push("line"));
    assert.equal(stack.handle({ key: "s", metaKey: true }), true);
    assert.deepEqual(hits, ["line"]);
    popLine();
    assert.equal(stack.handle({ key: "s", ctrlKey: true }), true);
    assert.deepEqual(hits, ["line", "page"]);
    popPage();
    assert.equal(stack.handle({ key: "s", ctrlKey: true }), false);
  });

  it("warns on leave only while something is unsaved", () => {
    assert.equal(shouldBlockNavigation(false, false), false);
    assert.equal(shouldBlockNavigation(true, false), true);
    assert.equal(shouldBlockNavigation(true, true), false);

    resetUnsavedFlags();
    assert.equal(unsavedActive(), false);
    setUnsavedFlag("job", true);
    assert.equal(unsavedActive(), true);
    setUnsavedFlag("job", false);
    assert.equal(unsavedActive(), false);
  });

  it("lets the accept handoff leave once, and still warns on a real unsaved edit", () => {
    resetUnsavedFlags();
    assert.equal(shouldBlockNavigation(true, false), true);
    assert.equal(shouldBlockNavigation(true, false, true), false);
    assert.equal(shouldBlockNavigation(false, false, false), false);
    assert.equal(consumeAcceptNavigationBypass(), false);

    allowAcceptNavigation();
    assert.equal(shouldBlockNavigation(true, false, consumeAcceptNavigationBypass()), false);
    assert.equal(consumeAcceptNavigationBypass(), false);
    assert.equal(shouldBlockNavigation(true, false), true, "the next leave still asks");
    assert.equal(shouldBlockNavigation(true, true), false);

    allowAcceptNavigation();
    allowAcceptNavigation();
    assert.equal(consumeAcceptNavigationBypass(), true);
    assert.equal(shouldBlockNavigation(true, false, consumeAcceptNavigationBypass()), false);
    assert.equal(shouldBlockNavigation(true, false), true);
  });

  it("keeps the phone save bar at the bottom, clear of the header and of dialogs", () => {
    const root = join(import.meta.dirname, "..");
    const bar = readFileSync(join(root, "components", "save", "sticky-save-bar.tsx"), "utf8");
    const shell = readFileSync(join(root, "components", "app-shell.tsx"), "utf8");
    const nav = readFileSync(join(root, "components", "nav-rail.tsx"), "utf8");
    const css = readFileSync(join(root, "styles.css"), "utf8");
    const mobile = nav.slice(nav.indexOf("export function MobileNavBar"), nav.indexOf("export function NavDrawer"));

    assert.match(bar, /estimate-save-desktop/);
    assert.match(bar, /estimate-save-phone/);
    assert.doesNotMatch(bar, /estimate-save-mobile/);
    assert.match(bar, /min-width: 768px/);
    assert.match(bar, /phone \? "md" : "sm"/);
    assert.match(bar, /phone \? "min-h-11 min-w-11 flex-1"/);
    assert.match(bar, /phone \? "secondary" : "ghost"/);
    assert.match(bar, /dirty && valid \? "primary" : "secondary"/);

    assert.match(shell, /id="estimate-save-phone"/);
    assert.match(shell, /data-testid="phone-save-bar"/);
    assert.match(shell, /z-40/);
    assert.match(shell, /md:hidden/);
    assert.match(shell, /--phone-save-bar/);
    assert.doesNotMatch(mobile, /estimate-save-mobile|estimate-save-phone/);

    const phoneCss = css.slice(css.indexOf(".phone-save-bar {"), css.indexOf(".phone-save-bar {") + 700);
    assert.match(phoneCss, /z-index:\s*40/);
    assert.match(phoneCss, /padding-bottom:\s*env\(safe-area-inset-bottom,\s*0px\)/);
    assert.doesNotMatch(phoneCss, /z-index:\s*50/);
    assert.match(css, /\.crok-column \{\s*padding-bottom:\s*calc\(var\(--phone-save-bar,\s*0px\)\s*\+\s*var\(--mint-panel,\s*0px\)\);/);
  });

  it("maps a mutation onto the same status words", () => {
    assert.equal(phaseFromFlags({ pending: true, error: true }), "saving");
    assert.equal(phaseFromFlags({ error: true }), "error");
    assert.equal(phaseFromFlags({ success: true }), "saved");
    assert.equal(phaseFromFlags({}), "idle");
    assert.equal(saveStatusText("saving"), "Saving…");
    assert.equal(saveStatusText("idle"), null);
  });
});
