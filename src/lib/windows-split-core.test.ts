import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isClientAbort } from "./client-abort.ts";
import { frameBox, frameWrite } from "./split-frame-place.ts";
import {
  WINDOWS_HIDE_MS,
  WINDOWS_IFRAME_HOLD_MS,
  WINDOWS_PAUSED,
  isWindowsPanePath,
  splitIframeHeld,
  windowsConnectSize,
  windowsDisplayHeld,
  windowsLongTaskPause,
} from "./windows-pane-core.ts";

const root = join(import.meta.dirname, "../..");

describe("split frame placement", () => {
  it("does not write when the rounded rect is unchanged", () => {
    const first = frameBox({ left: 10.4, top: 20.6, width: 800.2, height: 600.8 });
    assert.deepEqual(first, { left: 10, top: 21, width: 800, height: 601, hidden: false });
    assert.equal(frameWrite(null, first), first);
    assert.equal(frameWrite(first, frameBox({ left: 10.1, top: 21.2, width: 800.4, height: 601.1 })), null);
    const moved = frameBox({ left: 12, top: 21, width: 800, height: 601 });
    assert.equal(frameWrite(first, moved), moved);
    const hidden = frameBox({ left: 12, top: 21, width: 1, height: 601 });
    assert.equal(hidden.hidden, true);
    assert.equal(frameWrite(moved, hidden)?.hidden, true);
    assert.equal(frameWrite(hidden, hidden), null);
  });
});

describe("Windows connect size in a split", () => {
  it("clamps a split pane to 1920x1080 and 96 dpi", () => {
    assert.deepEqual(windowsConnectSize({ width: 2400.8, height: 1400.2, dpi: 192, split: true }), {
      width: 1920,
      height: 1080,
      dpi: 96,
    });
    assert.deepEqual(windowsConnectSize({ width: 800, height: 600, dpi: 192, split: true }), {
      width: 800,
      height: 600,
      dpi: 96,
    });
    assert.equal(windowsConnectSize({ width: 1, height: 600, dpi: 96, split: true }), null);
    assert.equal(windowsDisplayHeld({ width: 0, height: 400, frameHidden: false }), true);
    assert.equal(windowsDisplayHeld({ width: 800, height: 600, frameHidden: true }), true);
    assert.equal(windowsDisplayHeld({ width: 800, height: 600, frameHidden: false }), false);
  });

  it("keeps a whole window on the device dpi", () => {
    assert.deepEqual(windowsConnectSize({ width: 2560, height: 1440, dpi: 192, split: false }), {
      width: 2560,
      height: 1440,
      dpi: 192,
    });
    assert.equal(WINDOWS_HIDE_MS, 30_000);
  });
});

describe("split iframe stagger", () => {
  it("holds the third pane until Windows is ready, then one deferred pane at a time", () => {
    const base = { windows: false, windowsPresent: true, windowsReady: false, earlierDeferredLoaded: true };
    assert.equal(splitIframeHeld({ ...base, index: 1 }), false);
    assert.equal(splitIframeHeld({ ...base, index: 2 }), true);
    assert.equal(splitIframeHeld({ ...base, index: 2, windowsReady: true }), false);
    assert.equal(splitIframeHeld({ ...base, index: 3, windowsReady: true, earlierDeferredLoaded: false }), true);
    assert.equal(splitIframeHeld({ ...base, index: 3, windowsReady: true, earlierDeferredLoaded: true }), false);
    assert.equal(splitIframeHeld({ ...base, index: 2, windows: true, windowsReady: false }), false);
    assert.equal(splitIframeHeld({ ...base, index: 2, windowsPresent: false }), false);
    assert.equal(isWindowsPanePath("/apps/windows?desk=1"), true);
    assert.equal(isWindowsPanePath("/apps/windows"), true);
    assert.equal(isWindowsPanePath("/field"), false);
    assert.equal(WINDOWS_IFRAME_HOLD_MS, 5_000);
    assert.equal(WINDOWS_PAUSED, "Windows paused, click to resume");
  });
});

describe("Windows long-task pause", () => {
  it("pauses only while the desktop is live and the task is at least 2 seconds", () => {
    assert.equal(windowsLongTaskPause(2000, true), true);
    assert.equal(windowsLongTaskPause(1999, true), false);
    assert.equal(windowsLongTaskPause(4000, false), false);
  });
});

describe("aborted navigations", () => {
  it("treats an aborted reset as a client disconnect", () => {
    assert.equal(isClientAbort(Object.assign(new Error("aborted"), { code: "ECONNRESET" })), true);
    assert.equal(isClientAbort(new Error("aborted ECONNRESET")), true);
    assert.equal(isClientAbort(new Error("aborted")), true);
    assert.equal(isClientAbort(new Error("Could not open Windows.")), false);
  });
});

describe("Windows stays mounted when split turns on", () => {
  it("keeps the page inside one split row and does not listen to every scroll", () => {
    const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");
    const split = readFileSync(join(root, "src/components/page-split.tsx"), "utf8");
    const row = shell.slice(shell.indexOf("flex min-h-0 min-w-0 flex-1 flex-col"), shell.indexOf("mint-desktop-host"));
    assert.match(row, /<PageSplitRow/);
    assert.doesNotMatch(row, /wide \? \(/);
    assert.doesNotMatch(split, /addEventListener\("scroll", [^)]*, true\)/);
    assert.match(split, /bindFrameBox/);
    assert.match(split, /splitIframeHeld/);
  });
});
