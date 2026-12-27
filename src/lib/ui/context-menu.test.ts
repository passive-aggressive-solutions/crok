import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isContextMenuKey, menuCursor, menuPointFromKey, placeContextMenu, placeDestructiveLast, shouldKeepBrowserMenu, visibleMenuItems } from "./context-menu.ts";

describe("context menu", () => {
  it("opens from the context-menu key and Shift+F10", () => {
    assert.equal(isContextMenuKey({ key: "ContextMenu", shiftKey: false }), true);
    assert.equal(isContextMenuKey({ key: "F10", shiftKey: true }), true);
    assert.equal(isContextMenuKey({ key: "F10", shiftKey: false }), false);
    assert.equal(isContextMenuKey({ key: "Enter", shiftKey: true }), false);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: true, tagName: "div", contentEditable: false }), true);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: false, tagName: "input", contentEditable: false }), true);
    assert.equal(shouldKeepBrowserMenu({ shiftKey: false, tagName: "div", contentEditable: false }), false);
    assert.deepEqual(menuPointFromKey({ left: 12, bottom: 40 }), { clientX: 12, clientY: 40 });
    const ui = readFileSync(new URL("../../components/ui/context-menu.tsx", import.meta.url), "utf8");
    const tree = readFileSync(new URL("../../components/ui/tree.tsx", import.meta.url), "utf8");
    assert.match(ui, /isContextMenuKey/);
    assert.match(ui, /aria-haspopup="menu"|role="menu"/);
    assert.match(tree, /…/);
    assert.match(tree, /menuPointFromButton/);
    assert.match(tree, /menuRowHandlers/);
  });

  it("omits hidden items and moves only through the ones that remain", () => {
    const shown = visibleMenuItems([
      { id: "open", label: "Open", hidden: false },
      { id: "delete", label: "Delete", hidden: true },
      { id: "rename", label: "Rename" },
    ]);
    assert.deepEqual(
      shown.map((row) => row.id),
      ["open", "rename"],
    );
    assert.equal(menuCursor(shown.length, 0, "ArrowDown"), 1);
    assert.equal(menuCursor(shown.length, 1, "ArrowDown"), 0);
    assert.equal(menuCursor(shown.length, 0, "ArrowUp"), 1);
  });

  it("puts destructive actions last and separates that group", () => {
    const placed = placeDestructiveLast([
      { id: "delete", label: "Delete" },
      { id: "open", label: "Open" },
      { id: "void", label: "Void label" },
      { id: "print-pack", label: "Print packing list" },
    ]);
    assert.deepEqual(
      placed.map((item) => item.id),
      ["open", "print-pack", "delete", "void"],
    );
    assert.equal(placed[2]?.separator, true);
    assert.equal(placed[3]?.separator, undefined);
    assert.equal(placeDestructiveLast([{ id: "delete", label: "Delete" }])[0]?.separator, undefined);
    const ui = readFileSync(new URL("../../components/ui/context-menu.tsx", import.meta.url), "utf8");
    assert.match(ui, /role="separator"/);
  });

  it("flips and clamps the menu inside an 8px viewport margin", () => {
    const room = placeContextMenu({ x: 20, y: 20, menuWidth: 160, menuHeight: 240, viewportWidth: 800, viewportHeight: 600 });
    assert.deepEqual(room, { left: 20, top: 20, maxHeight: null });
    const right = placeContextMenu({ x: 760, y: 40, menuWidth: 180, menuHeight: 200, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(right.left, 580);
    assert.equal(right.top, 40);
    assert.equal(right.maxHeight, null);
    assert.ok(right.left + 180 <= 800 - 8);
    const bottom = placeContextMenu({ x: 24, y: 520, menuWidth: 180, menuHeight: 220, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(bottom.top, 300);
    assert.equal(bottom.left, 24);
    assert.equal(bottom.maxHeight, null);
    assert.ok(bottom.top + 220 <= 600 - 8);
    const corner = placeContextMenu({ x: 790, y: 580, menuWidth: 200, menuHeight: 260, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(corner.left, 590);
    assert.equal(corner.top, 320);
    assert.equal(corner.maxHeight, null);
    const edge = placeContextMenu({ x: 4, y: 2, menuWidth: 40, menuHeight: 30, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(edge.left, 8);
    assert.equal(edge.top, 8);
    const tall = placeContextMenu({ x: 30, y: 400, menuWidth: 180, menuHeight: 900, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(tall.maxHeight, 584);
    assert.equal(tall.top, 8);
    assert.equal(tall.left, 30);
    assert.ok(tall.top + (tall.maxHeight ?? 0) <= 600 - 8);
    const wide = placeContextMenu({ x: 700, y: 40, menuWidth: 900, menuHeight: 40, viewportWidth: 800, viewportHeight: 600 });
    assert.equal(wide.left, 8);
    assert.equal(wide.maxHeight, null);
    const ui = readFileSync(new URL("../../components/ui/context-menu.tsx", import.meta.url), "utf8");
    assert.match(ui, /createPortal/);
    assert.match(ui, /whitespace-nowrap/);
    assert.match(ui, /min-w-max/);
    assert.match(ui, /placeContextMenu/);
    assert.match(ui, /position: fixed|fixed z-\[80\]/);
  });
});
