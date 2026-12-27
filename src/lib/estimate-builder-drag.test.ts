import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  commitDragPositions,
  dragPastThreshold,
  dragTransform,
  pointerGesture,
  followerIds,
  paintPlan,
  queueDragPaint,
  type DragFrame,
} from "./estimate-builder-drag.ts";

const frames: DragFrame[] = [
  { id: "area-1", kind: "area", refId: 1, x: 0, y: 0, w: 1400, h: 700 },
  { id: "system-1", kind: "system", refId: 1, x: 16, y: 16, w: 760, h: 520 },
  { id: "system-2", kind: "system", refId: 2, x: 860, y: 16, w: 400, h: 400 },
  { id: "zone-1", kind: "zone", refId: 1, x: 40, y: 48, w: 320, h: 220 },
  { id: "zone-2", kind: "zone", refId: 2, x: 400, y: 48, w: 320, h: 220 },
  { id: "zone-3", kind: "zone", refId: 3, x: 880, y: 48, w: 300, h: 200 },
  { id: "shell-1", kind: "shell", refId: 1, x: 56, y: 80, w: 240, h: 140 },
  { id: "shell-2", kind: "shell", refId: 2, x: 420, y: 80, w: 240, h: 140 },
  { id: "shell-3", kind: "shell", refId: 3, x: 900, y: 80, w: 220, h: 120 },
];

const items = [
  { id: 10, shellId: 1 },
  { id: 11, shellId: 2 },
  { id: 12, shellId: 3 },
];

const muscles = [
  { id: 7, shellId: 1 },
  { id: 8, shellId: 3 },
];

const nodeIds = [
  ...frames.map((frame) => frame.id),
  ...items.map((item) => String(item.id)),
  ...muscles.map((muscle) => `muscle-${muscle.id}`),
];

test("a shell drag paints that shell, its blocks, and the lines that touch them", () => {
  const followers = followerIds({ dragId: "shell-1", frames, items, muscles });
  assert.deepEqual(followers.sort(), ["10", "muscle-7"]);
  const plan = paintPlan({
    nodeIds,
    edges: [
      { id: "flow-1", source: "shell-1", target: "shell-2" },
      { id: "item-4", source: "11", target: "12" },
      { id: "labor-7-10", source: "muscle-7", target: "10" },
    ],
    dragId: "shell-1",
    followerIds: followers,
  });
  assert.deepEqual(plan.paintNodeIds.sort(), ["10", "muscle-7", "shell-1"]);
  assert.deepEqual(plan.paintEdgeIds.sort(), ["flow-1", "labor-7-10"]);
  assert.ok(plan.idleNodeIds.includes("shell-2"));
  assert.ok(plan.idleNodeIds.includes("shell-3"));
  assert.ok(plan.idleNodeIds.includes("11"));
  assert.equal(plan.idleNodeIds.some((id) => plan.paintNodeIds.includes(id)), false);
});

test("a system drag takes its zones and shells and leaves the other system idle", () => {
  const followers = followerIds({ dragId: "system-1", frames, items, muscles });
  assert.ok(followers.includes("zone-1"));
  assert.ok(followers.includes("shell-1"));
  assert.ok(followers.includes("shell-2"));
  assert.ok(followers.includes("10"));
  assert.equal(followers.includes("system-2"), false);
  assert.equal(followers.includes("shell-3"), false);
  assert.equal(followers.includes("12"), false);
  const plan = paintPlan({
    nodeIds,
    edges: [{ id: "flow-9", source: "system-1", target: "system-2" }],
    dragId: "system-1",
    followerIds: followers,
  });
  assert.equal(plan.paintNodeIds.includes("system-2"), false);
  assert.equal(plan.paintEdgeIds.includes("flow-9"), true);
  assert.ok(plan.idleNodeIds.includes("shell-3"));
});

test("pointer moves paint once per frame and do not re-render idle nodes", () => {
  const followers = followerIds({ dragId: "shell-1", frames, items, muscles });
  const plan = paintPlan({
    nodeIds,
    edges: [{ id: "flow-1", source: "shell-1", target: "shell-2" }],
    dragId: "shell-1",
    followerIds: followers,
  });
  const renders = new Map(nodeIds.map((id) => [id, 0]));
  const clock = { queued: false, paint: null as (() => void) | null };
  const scheduled: Array<() => void> = [];
  for (let move = 0; move < 30; move += 1) {
    queueDragPaint(
      clock,
      () => {
        for (const id of plan.paintNodeIds) renders.set(id, (renders.get(id) ?? 0) + 1);
      },
      (run) => {
        scheduled.push(run);
      },
    );
  }
  assert.equal(scheduled.length, 1);
  assert.equal(renders.get("shell-3"), 0);
  const fire = scheduled[0];
  if (fire) fire();
  for (const id of plan.paintNodeIds) assert.equal(renders.get(id), 1);
  for (const id of plan.idleNodeIds) assert.equal(renders.get(id), 0);
  assert.equal(dragTransform(12, 4), "translate3d(12px, 4px, 0)");
  assert.equal(dragPastThreshold(3, 0), false);
  assert.equal(dragPastThreshold(4, 0), true);
  assert.equal(pointerGesture(0, 0), "click");
  assert.equal(pointerGesture(3, 0), "click");
  assert.equal(pointerGesture(0, 3), "click");
  assert.equal(pointerGesture(2, 2), "click");
  assert.equal(pointerGesture(4, 0), "drag");
  assert.equal(pointerGesture(0, 4), "drag");
  assert.equal(pointerGesture(3, 3), "drag");
});

test("a position commit keeps idle node objects", () => {
  const nodes = [
    { id: "shell-1", x: 10, y: 20 },
    { id: "shell-2", x: 400, y: 20 },
    { id: "shell-3", x: 800, y: 20 },
  ];
  const next = commitDragPositions(nodes, ["shell-1"], 15, -4);
  assert.equal(next[1], nodes[1]);
  assert.equal(next[2], nodes[2]);
  assert.notEqual(next[0], nodes[0]);
  assert.deepEqual(next[0], { id: "shell-1", x: 25, y: 16 });
  assert.equal(commitDragPositions(nodes, ["shell-1"], 0, 0), nodes);
});

test("the canvas paints a drag without rebuilding nodes, and the zoom icons stay labeled", () => {
  const canvas = readFileSync(new URL("../components/estimate-builder-canvas.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8");
  assert.match(canvas, /queueDragPaint/);
  assert.match(canvas, /dragTransform/);
  assert.match(canvas, /paintPlan/);
  assert.doesNotMatch(canvas, /setDrag/);
  assert.doesNotMatch(canvas, /onPointerMove[\s\S]{0,500}setHold/);
  assert.match(canvas, /aria-label="Zoom in"/);
  assert.match(canvas, /aria-label="Zoom out"/);
  assert.match(canvas, /aria-label="Fit view"/);
  assert.match(canvas, /title="Zoom in"/);
  assert.match(canvas, /title="Zoom out"/);
  assert.match(canvas, /title="Fit view"/);
  assert.match(css, /\.builder-flow \.builder-zoom button:hover/);
  assert.match(css, /color: var\(--color-fg\)/);
  assert.match(css, /stroke: currentColor/);
  assert.doesNotMatch(css, /\.builder-flow \.react-flow__controls-button \{\s*background: #1c2128/);
});
