import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_FRAME,
  clampToContents,
  contentMinimum,
  frameContains,
  framesOverlap,
  reparentTarget,
  resizeFrame,
  settleLayout,
  type LayoutNode,
} from "./estimate-builder-layout.ts";
import { FRAME_HEAD, FRAME_PAD, layoutBoardFrames } from "./estimate-builder-shell.ts";

function node(partial: Partial<LayoutNode> & Pick<LayoutNode, "id" | "kind" | "refId">): LayoutNode {
  return {
    name: partial.id,
    parentId: null,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    explicitW: null,
    explicitH: null,
    ...partial,
  };
}

test("a parent contains its children and siblings do not overlap", () => {
  const settled = settleLayout(
    [
      node({ id: "area-1", kind: "area", refId: 1, x: 0, y: 0 }),
      node({ id: "system-1", kind: "system", refId: 1, parentId: "area-1", x: 400, y: 200, explicitW: 180, explicitH: 96 }),
      node({ id: "zone-1", kind: "zone", refId: 1, parentId: "system-1", x: 80, y: 40, w: 240, h: 160 }),
      node({ id: "zone-2", kind: "zone", refId: 2, parentId: "system-1", x: 90, y: 50, w: 240, h: 160 }),
      node({ id: "shell-1", kind: "shell", refId: 1, parentId: "zone-1", x: 96, y: 80, w: 200, h: 132, explicitW: 200, explicitH: 132 }),
    ],
    { pad: FRAME_PAD, head: FRAME_HEAD },
  );
  const system = settled.find((row) => row.id === "system-1");
  const zones = settled.filter((row) => row.kind === "zone");
  const shell = settled.find((row) => row.id === "shell-1");
  assert.ok(system && shell);
  for (const zone of zones) assert.equal(frameContains(system, zone), true, zone.id);
  const zone = settled.find((row) => row.id === "zone-1");
  assert.ok(zone);
  assert.equal(frameContains(zone, shell), true);
  assert.equal(framesOverlap(zones[0]!, zones[1]!, 0), false);
  const again = settleLayout(settled, { pad: FRAME_PAD, head: FRAME_HEAD });
  assert.deepEqual(
    again.map((row) => [row.id, row.x, row.y, row.w, row.h]),
    settled.map((row) => [row.id, row.x, row.y, row.w, row.h]),
  );
});

test("the board layout keeps a zone inside its system after a bad stored origin", () => {
  const boxes = layoutBoardFrames({
    areas: [{ id: 1, name: "Bay", x: 0, y: 0 }],
    systems: [{ id: 1, name: "Line", areaId: 1, x: 400, y: 200, width: 180, height: 96 }],
    zones: [{ id: 1, name: "End", systemId: 1, x: 80, y: 40 }],
    shells: [{ id: 1, name: "Gear", zoneId: 1, x: 100, y: 80, sortOrder: 0 }],
    flowLinks: [],
    items: [],
    muscles: [],
  });
  const system = boxes.find((box) => box.id === "system-1");
  const zone = boxes.find((box) => box.id === "zone-1");
  const shell = boxes.find((box) => box.id === "shell-1");
  assert.ok(system && zone && shell);
  assert.equal(frameContains(system, zone), true);
  assert.equal(frameContains(zone, shell), true);
  assert.ok(system.w > 180 || system.x < 400);
});

test("a resize cannot cut through the contents", () => {
  const min = contentMinimum([{ x: 40, y: 70, w: 200, h: 132 }], FRAME_PAD, FRAME_HEAD, EMPTY_FRAME.zone);
  const shrunk = resizeFrame({
    edge: "e",
    box: { x: 20, y: 20, w: 400, h: 280 },
    dx: -300,
    dy: 0,
    minW: min.minW,
    minH: min.minH,
  });
  const clamped = clampToContents(shrunk, [{ x: 40, y: 70, w: 200, h: 132 }], FRAME_PAD, FRAME_HEAD, EMPTY_FRAME.zone.w, EMPTY_FRAME.zone.h);
  assert.ok(clamped.w >= 200);
  assert.equal(frameContains(clamped, { x: 40, y: 70, w: 200, h: 132 }), true);
  const west = resizeFrame({
    edge: "w",
    box: { x: 10, y: 10, w: 300, h: 200 },
    dx: 250,
    dy: 0,
    minW: 220,
    minH: 120,
  });
  assert.equal(west.w, 220);
  assert.equal(west.x + west.w, 310);
});

test("a drop finds the smallest frame that can hold the point", () => {
  const frames = [
    { id: "area-1", kind: "area", refId: 1, x: 0, y: 0, w: 800, h: 600 },
    { id: "area-2", kind: "area", refId: 2, x: 900, y: 0, w: 400, h: 400 },
    { id: "system-1", kind: "system", refId: 1, x: 40, y: 40, w: 500, h: 400 },
    { id: "system-2", kind: "system", refId: 2, x: 80, y: 80, w: 200, h: 160 },
  ];
  assert.equal(reparentTarget({ kind: "zone", x: 100, y: 100, selfId: "zone-9", frames }), 2);
  assert.equal(reparentTarget({ kind: "system", x: 950, y: 40, selfId: "system-9", frames }), 2);
  assert.equal(reparentTarget({ kind: "shell", x: 10, y: 10, selfId: "shell-1", frames }), null);
});
