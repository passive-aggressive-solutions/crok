import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WINDOWS_PANE_SANDBOX,
  officeKeepMode,
  paneOverlayStyle,
  windowsEmbedMode,
  windowsPaneSrc,
} from "./pane-embed-core.ts";

const root = join(import.meta.dirname, "../..");

test("spreadsheet overlay fills the window only when no split is open", () => {
  assert.equal(officeKeepMode({ embedded: false, splitOn: false, mainIsFrame: false }), "viewport");
  assert.equal(officeKeepMode({ embedded: true, splitOn: false, mainIsFrame: false }), "frame");
  assert.equal(officeKeepMode({ embedded: true, splitOn: true, mainIsFrame: true }), "frame");
});

test("after a swap the top spreadsheet does not paint a second editor over the frame", () => {
  assert.equal(officeKeepMode({ embedded: false, splitOn: true, mainIsFrame: true }), "hidden");
});

test("a live spreadsheet on a split stays in the main pane at 2, 3, and 4 panes", () => {
  assert.equal(officeKeepMode({ embedded: false, splitOn: true, mainIsFrame: false }), "pane");
  const widths = [800, 520, 400];
  for (const width of widths) {
    const style = paneOverlayStyle({ left: 52, top: 64, width, height: 640 });
    assert.equal(style.position, "fixed");
    assert.equal(style.left, "52px");
    assert.equal(style.top, "64px");
    assert.equal(style.width, `${width}px`);
    assert.equal(style.height, "640px");
    assert.equal(style.right, "auto");
    assert.equal(style.bottom, "auto");
    assert.equal(style.contain, "paint");
    assert.equal(style.display, undefined);
    const text = JSON.stringify(style);
    assert.equal(text.includes("100vw"), false);
    assert.equal(text.includes("100vh"), false);
    assert.equal(text.includes("100dvh"), false);
  }
});

test("an unmeasured pane stays hidden instead of falling back to the window", () => {
  for (const box of [null, { left: 0, top: 0, width: 0, height: 400 }, { left: 0, top: 0, width: 400, height: 1 }]) {
    const style = paneOverlayStyle(box);
    assert.equal(style.display, "none");
    assert.equal(style.width, "0px");
    assert.equal(style.height, "0px");
  }
});

test("Windows embeds in a pane and does not open a second desktop over an adopted frame", () => {
  assert.equal(windowsEmbedMode({ embedded: false, splitOn: false, mainIsFrame: false }), "popup");
  assert.equal(windowsEmbedMode({ embedded: true, splitOn: false, mainIsFrame: false }), "pane");
  assert.equal(windowsEmbedMode({ embedded: false, splitOn: true, mainIsFrame: false }), "pane");
  assert.equal(windowsEmbedMode({ embedded: false, splitOn: true, mainIsFrame: true }), "hidden");
  assert.equal(windowsEmbedMode({ embedded: true, splitOn: true, mainIsFrame: true }), "pane");
});

test("the pane frame accepts only the same-origin handoff", () => {
  const ticket = "ab".repeat(32);
  assert.equal(windowsPaneSrc(`/api/windows/launch?ticket=${ticket}`), `/api/windows/launch?ticket=${ticket}`);
  assert.equal(windowsPaneSrc("https://windows.example.test/guacamole/#/client/x"), null);
  assert.equal(windowsPaneSrc(`/api/windows/launch?ticket=${ticket}&data=secret`), null);
  assert.equal(windowsPaneSrc("/api/windows/launch?ticket=short"), null);
  assert.equal(windowsPaneSrc("//windows.example.test/guacamole/"), null);
  assert.equal(windowsPaneSrc(`/api/windows/launch?ticket=${ticket}#/client`), null);
});

test("the Windows frame cannot leave the pane on its own", () => {
  const tokens = WINDOWS_PANE_SANDBOX.split(" ");
  assert.ok(tokens.includes("allow-scripts"));
  assert.ok(tokens.includes("allow-same-origin"));
  assert.equal(tokens.includes("allow-fullscreen"), false);
  assert.equal(tokens.includes("allow-top-navigation"), false);
  assert.equal(tokens.includes("allow-top-navigation-by-user-activation"), false);
  assert.equal(tokens.includes("allow-popups"), false);
  assert.equal(tokens.includes("allow-popups-to-escape-sandbox"), false);
});

test("the spreadsheet overlay and the Windows frame are sized to the pane", () => {
  const keep = readFileSync(join(root, "src/components/office-keep.tsx"), "utf8");
  const windows = readFileSync(join(root, "src/components/windows-desk.tsx"), "utf8");
  const windowsKeep = readFileSync(join(root, "src/components/windows-keep.tsx"), "utf8");
  const view = readFileSync(join(root, "src/components/windows-view.tsx"), "utf8");
  const split = readFileSync(join(root, "src/components/page-split.tsx"), "utf8");
  const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");
  const hook = readFileSync(join(root, "src/components/use-pane-embed.ts"), "utf8");

  assert.match(split, /data-split-main-body/);
  assert.match(split, /data-split-main-frame/);
  assert.match(keep, /officeKeepMode/);
  assert.match(keep, /paneOverlayStyle/);
  assert.match(keep, /contain: "paint"/);
  assert.match(keep, /left: "0px"/);
  assert.match(keep, /left: "var\(--nav-rail-offset, 0px\)"/);
  assert.doesNotMatch(keep, /100vw|100vh|100dvh/);
  assert.doesNotMatch(keep, /requestFullscreen/);

  assert.match(windows, /windowsEmbedMode/);
  assert.match(windows, /data-windows-slot/);
  assert.match(windowsKeep, /WindowsView/);
  assert.doesNotMatch(windows, /<iframe/);
  assert.doesNotMatch(windowsKeep, /<iframe/);
  assert.doesNotMatch(view, /<iframe/);
  assert.doesNotMatch(`${windows}\n${view}`, /guacamole\.example|\/guacamole\/#/);
  assert.match(view, /data-testid="windows-pane"/);
  assert.match(view, /data-testid="windows-fullscreen"/);
  assert.match(view, /data-testid="windows-recovery"/);
  assert.match(view, /data-testid="windows-try-again"/);
  assert.match(view, /absolute inset-0 h-full w-full/);
  assert.match(view, /Try again/);
  assert.match(view, /Ctrl\+Alt\+Del/);
  assert.match(view, /guacamole-common-js/);
  assert.match(view, /Full screen/);
  assert.match(view, /Exit full screen/);
  assert.doesNotMatch(windows, /100vw|100vh|100dvh/);
  assert.doesNotMatch(view, /100vw|100vh|100dvh/);
  assert.doesNotMatch(view, /allow="fullscreen"|allowfullscreen/i);
  const fullscreen = view.slice(view.indexOf("function toggleFullScreen"));
  assert.match(fullscreen, /requestFullscreen/);
  assert.equal(view.split("requestFullscreen").length, 2);
  assert.doesNotMatch(view.slice(0, view.indexOf("function toggleFullScreen")), /requestFullscreen/);

  assert.match(hook, /ResizeObserver/);
  assert.match(hook, /data-split-main-body/);
  assert.doesNotMatch(hook, /window\.addEventListener\(\s*"resize"/);
  assert.doesNotMatch(hook, /innerWidth|innerHeight|100vw|100vh/);

  assert.match(shell, /documentInSplit\(\)/);

  const slicer = readFileSync(join(root, "src/components/material-summary-popout.tsx"), "utf8");
  assert.match(slicer, /officeKeepMode/);
  assert.match(slicer, /paneOverlayStyle/);
  assert.match(slicer, /useSplitPlacement/);
  assert.match(slicer, /data-material-slicer-place/);
  assert.match(slicer, /mode === "pane" \? paneOverlayStyle\(place\.box\)/);
  assert.match(slicer, /style=\{paneStyle \?\? undefined\}/);
  assert.match(slicer, /inPane\s*\?\s*"fixed z-50 flex min-h-0 flex-col overflow-hidden bg-black\/50 p-3"/);
});
