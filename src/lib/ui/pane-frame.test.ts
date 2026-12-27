import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { placeContextMenu } from "./context-menu.ts";
import { boxInsideFrame, visiblePaneFrame, viewportBox } from "./pane-frame.ts";

describe("pane frame", () => {
  it("keeps a popup inside the visible part of a pane", () => {
    const viewport = viewportBox(1400, 800);
    const right = visiblePaneFrame({ left: 920, top: 48, width: 560, height: 740 }, viewport);
    assert.ok(right);
    assert.equal(right.left, 920);
    assert.equal(right.width, 480);
    const off = visiblePaneFrame({ left: 1500, top: 0, width: 200, height: 400 }, viewport);
    assert.equal(off, null);
    const clipped = visiblePaneFrame({ left: -40, top: -20, width: 300, height: 200 }, viewport);
    assert.deepEqual(clipped, { left: 0, top: 0, width: 260, height: 180 });
  });

  it("clamps a menu and a tall panel to the right pane", () => {
    const frame = { left: 900, top: 56, width: 460, height: 700 };
    const menu = placeContextMenu({
      x: 1280,
      y: 640,
      menuWidth: 220,
      menuHeight: 180,
      viewportWidth: 1400,
      viewportHeight: 800,
      frame,
    });
    assert.ok(boxInsideFrame({ left: menu.left, top: menu.top, width: 220, height: menu.maxHeight ?? 180 }, frame));
    assert.equal(menu.maxHeight, null);
    const tall = placeContextMenu({
      x: 980,
      y: 400,
      menuWidth: 200,
      menuHeight: 900,
      viewportWidth: 1400,
      viewportHeight: 800,
      frame,
    });
    assert.equal(tall.maxHeight, frame.height - 16);
    assert.ok(boxInsideFrame({ left: tall.left, top: tall.top, width: 200, height: tall.maxHeight ?? 0 }, frame));
    assert.ok(tall.left >= frame.left + 8);
    assert.ok(tall.left + 200 <= frame.left + frame.width - 8);
  });

  it("still clamps to the viewport when no pane is open", () => {
    const room = placeContextMenu({ x: 20, y: 20, menuWidth: 160, menuHeight: 240, viewportWidth: 800, viewportHeight: 600 });
    assert.deepEqual(room, { left: 20, top: 20, maxHeight: null });
    const corner = placeContextMenu({ x: 790, y: 580, menuWidth: 200, menuHeight: 260, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(corner.left, 590);
    assert.equal(corner.top, 320);
  });

  it("sends dialogs through the pane layer and keeps the window path", () => {
    const dialog = readFileSync(new URL("../../components/ui/dialog.tsx", import.meta.url), "utf8");
    const menu = readFileSync(new URL("../../components/ui/context-menu.tsx", import.meta.url), "utf8");
    const split = readFileSync(new URL("../../components/page-split.tsx", import.meta.url), "utf8");
    const vault = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
    const frame = readFileSync(new URL("../../components/ui/pane-frame.tsx", import.meta.url), "utf8");
    assert.match(dialog, /usePaneHost/);
    assert.match(dialog, /placeContextMenu/);
    assert.match(menu, /paneFrameAtPoint|pane\?\.frame/);
    assert.match(split, /data-pane-frame|PaneFrame/);
    assert.match(split, /pane="embed"/);
    assert.match(split, /pane="main"/);
    assert.match(vault, /PaneModal/);
    assert.match(vault, /data-testid="vault-trash"/);
    assert.match(frame, /contain: "paint"/);
    assert.match(frame, /data-pane-layer/);
  });
});
