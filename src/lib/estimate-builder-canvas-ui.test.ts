import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  applyLockedRects,
  dragPlan,
  emptyDocks,
  emptyPins,
  grabbedFrameId,
  levelIsPinned,
  nestFrames,
  parseDocks,
  parsePins,
  readDocks,
  readPins,
  setDockMode,
  setLevelPinned,
  stillForCommit,
  togglePin,
  writeDocks,
  writePins,
  type PinFrame,
} from "./estimate-builder-pin.ts";
import {
  OPEN_ZOOM_MS,
  OVERVIEW_ZOOM_MS,
  anchorViewport,
  easeInOut,
  fitViewport,
  firstArea,
  lerpViewport,
  openingZoomDecision,
  resetOpeningZoomPlayed,
  stepOpeningZoom,
  viewportTransform,
  workingZoom,
  type OpeningZoom,
} from "./estimate-builder-zoom.ts";

const frames: PinFrame[] = [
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

function ancestors(id: string, nested = nestFrames(frames)): string[] {
  const byId = new Map(nested.map((frame) => [frame.id, frame]));
  const out: string[] = [];
  let cursor = byId.get(id)?.parentId ?? null;
  while (cursor) {
    out.push(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return out;
}

test("grabbing a shell moves only that shell, not its zone, system, or area", () => {
  const hits = grabbedFrameId([
    { id: "shell-1", kind: "shell", handle: true },
    { id: "zone-1", kind: "zone", handle: false },
    { id: "system-1", kind: "system", handle: false },
    { id: "area-1", kind: "area", handle: false },
  ]);
  assert.equal(hits, "shell-1");
  const plan = dragPlan({ dragId: "shell-1", frames: nestFrames(frames), pinned: [] });
  assert.ok(plan);
  assert.deepEqual(plan.moveIds, ["shell-1"]);
  assert.deepEqual(plan.still, []);
  for (const ancestor of ancestors("shell-1")) assert.equal(plan.moveIds.includes(ancestor), false);
});

test("a container header drag moves that container and its children, not its parents", () => {
  assert.equal(
    grabbedFrameId([
      { id: "zone-1", kind: "zone", handle: true },
      { id: "shell-1", kind: "shell", handle: true },
    ]),
    "zone-1",
  );
  assert.equal(
    grabbedFrameId([
      { id: "zone-1", kind: "zone", handle: false },
      { id: "shell-1", kind: "shell", handle: true },
    ]),
    "shell-1",
  );
  const zone = dragPlan({ dragId: "zone-1", frames: nestFrames(frames), pinned: [] });
  assert.ok(zone);
  assert.deepEqual(zone.moveIds.sort(), ["shell-1", "zone-1"]);
  assert.equal(zone.moveIds.includes("system-1"), false);
  assert.equal(zone.moveIds.includes("area-1"), false);
  const system = dragPlan({ dragId: "system-1", frames: nestFrames(frames), pinned: [] });
  assert.ok(system);
  assert.ok(system.moveIds.includes("system-1"));
  assert.ok(system.moveIds.includes("zone-1"));
  assert.ok(system.moveIds.includes("shell-2"));
  assert.equal(system.moveIds.includes("area-1"), false);
  assert.equal(system.moveIds.includes("shell-3"), false);
  assert.equal(system.moveIds.includes("system-2"), false);
});

test("a pinned frame cannot be dragged, and a pinned child stays put when its parent moves", () => {
  assert.equal(dragPlan({ dragId: "shell-1", frames: nestFrames(frames), pinned: ["shell-1"] }), null);
  const zone = dragPlan({ dragId: "zone-1", frames: nestFrames(frames), pinned: ["shell-1"] });
  assert.ok(zone);
  assert.deepEqual(zone.moveIds, ["zone-1"]);
  assert.deepEqual(zone.still, [{ kind: "shell", id: 1 }]);
  const system = dragPlan({ dragId: "system-1", frames: nestFrames(frames), pinned: ["zone-1"] });
  assert.ok(system);
  assert.ok(system.moveIds.includes("zone-2"));
  assert.ok(system.moveIds.includes("shell-2"));
  assert.equal(system.moveIds.includes("zone-1"), false);
  assert.equal(system.moveIds.includes("shell-1"), false);
  assert.ok(system.still.some((row) => row.kind === "zone" && row.id === 1));
  assert.ok(system.still.some((row) => row.kind === "shell" && row.id === 1));
  const shell = dragPlan({ dragId: "shell-2", frames: nestFrames(frames), pinned: ["shell-1"] });
  assert.ok(shell);
  const still = stillForCommit(shell, nestFrames(frames), ["shell-1"]);
  assert.deepEqual(still, [{ kind: "shell", id: 1 }]);
  assert.equal(still.some((row) => row.id === shell.refId), false);
});

test("pins default to empty, lock the box, and remember one level for this user and estimate", () => {
  assert.deepEqual(parsePins(null), emptyPins());
  assert.deepEqual(parsePins("nope"), emptyPins());
  assert.deepEqual(parsePins(JSON.stringify({ ids: ["job-1", "shell-1", "shell-0"], rects: { "shell-1": { x: 4, y: 5, w: 6, h: 7 } } })), {
    ids: ["shell-1"],
    rects: { "shell-1": { x: 4, y: 5, w: 6, h: 7 } },
  });
  const grown = frames.map((frame) => (frame.id === "area-1" ? { ...frame, w: 2000, h: 900, x: 30, y: 12 } : frame));
  const pinned = togglePin(emptyPins(), "area-1", { x: 0, y: 0, w: 1400, h: 700 });
  const locked = applyLockedRects(grown, pinned);
  const area = locked.find((frame) => frame.id === "area-1");
  assert.equal(area?.x, 0);
  assert.equal(area?.y, 0);
  assert.equal(area?.w, 1400);
  assert.equal(area?.h, 700);
  assert.equal(locked.find((frame) => frame.id === "shell-1"), grown.find((frame) => frame.id === "shell-1"));
  const allAreas = setLevelPinned(emptyPins(), frames, "area", true);
  assert.equal(levelIsPinned(allAreas, ["area-1"]), true);
  assert.equal(levelIsPinned(allAreas, ["system-1"]), false);
  const cleared = setLevelPinned(allAreas, frames, "area", false);
  assert.deepEqual(cleared.ids, []);
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
    removeItem: (key: string) => {
      memory.delete(key);
    },
  };
  writePins(store, "person-a", "ref-a", pinned);
  assert.deepEqual(readPins(store, "person-a", "ref-a").ids, ["area-1"]);
  assert.deepEqual(readPins(store, "person-b", "ref-a").ids, []);
  assert.deepEqual(readPins(store, "person-a", "ref-b").ids, []);
  writePins(store, "person-a", "ref-a", emptyPins());
  assert.equal(memory.size, 0);
});

test("side panels default to pinned open and remember auto-hide per user", () => {
  assert.deepEqual(parseDocks(null), emptyDocks());
  assert.deepEqual(parseDocks("{"), emptyDocks());
  const auto = setDockMode(emptyDocks(), "library", "auto");
  assert.equal(auto.library, "auto");
  assert.equal(auto.inspector, "pinned");
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
    removeItem: (key: string) => {
      memory.delete(key);
    },
  };
  writeDocks(store, "person-a", auto);
  assert.equal(readDocks(store, "person-a").library, "auto");
  assert.equal(readDocks(store, "person-b").inspector, "pinned");
  writeDocks(store, "person-a", emptyDocks());
  assert.equal(memory.size, 0);
});

test("the opening zoom fits the tree, then lifts toward a readable shell without a fixed zoom", () => {
  assert.ok(OPEN_ZOOM_MS >= 1200 && OPEN_ZOOM_MS <= 2000);
  assert.ok(OVERVIEW_ZOOM_MS >= 600 && OVERVIEW_ZOOM_MS < OPEN_ZOOM_MS);
  const fit = fitViewport({
    frames: [{ x: 0, y: 0, w: 100, h: 100 }],
    viewWidth: 400,
    viewHeight: 300,
    margin: 20,
    minZoom: 0.25,
    maxZoom: 4,
  });
  assert.deepEqual(fit, { x: 70, y: 20, zoom: 2.6 });
  assert.equal(fitViewport({ frames: [], viewWidth: 400, viewHeight: 300, margin: 20, minZoom: 0.25, maxZoom: 4 }), null);
  const wide = fitViewport({
    frames: [{ x: 0, y: 0, w: 2000, h: 1200 }],
    viewWidth: 900,
    viewHeight: 700,
    margin: 28,
    minZoom: 0.25,
    maxZoom: 1.75,
  });
  assert.ok(wide);
  assert.ok(wide.zoom < 0.5);
  const lifted = workingZoom({
    overviewZoom: 0.8,
    shellWidth: 200,
    shellHeight: 180,
    viewWidth: 1000,
    viewHeight: 900,
    minZoom: 0.25,
    maxZoom: 4,
  });
  const ratio = lifted / 0.8;
  assert.ok(ratio > 2 && ratio < 2.5);
  assert.notEqual(ratio, 2);
  assert.notEqual(ratio, 2.5);
  const already = workingZoom({
    overviewZoom: 1.5,
    shellWidth: 220,
    shellHeight: 160,
    viewWidth: 700,
    viewHeight: 500,
    minZoom: 0.25,
    maxZoom: 4,
  });
  assert.equal(already, 1.5);
  const area = firstArea(frames);
  assert.equal(area?.id, "area-1");
  const parked = anchorViewport({ anchorX: area?.x ?? 0, anchorY: area?.y ?? 0, zoom: lifted, margin: 28 });
  assert.equal(parked.x, 28);
  assert.equal(parked.y, 28);
  assert.equal(parked.zoom, lifted);
  assert.equal(easeInOut(0), 0);
  assert.equal(easeInOut(1), 1);
  assert.equal(easeInOut(0.5), 0.5);
  const from = { x: 0, y: 0, zoom: wide.zoom };
  const to = parked;
  assert.deepEqual(lerpViewport(from, to, 0), from);
  assert.deepEqual(lerpViewport(from, to, 1), to);
  assert.equal(viewportTransform({ x: 12, y: 4, zoom: 1.25 }), "translate(12px,4px) scale(1.25)");
});

test("wheel, pointer, key, and zoom controls cancel the opening zoom where it is", () => {
  resetOpeningZoomPlayed();
  assert.equal(openingZoomDecision({ played: false, frameCount: 0, reduced: false }), "skip");
  assert.equal(openingZoomDecision({ played: true, frameCount: 4, reduced: false }), "skip");
  assert.equal(openingZoomDecision({ played: false, frameCount: 4, reduced: true }), "jump");
  assert.equal(openingZoomDecision({ played: false, frameCount: 4, reduced: false }), "animate");
  const from = { x: 10, y: 20, zoom: 0.4 };
  const to = { x: 28, y: 28, zoom: 1 };
  const running: OpeningZoom = {
    phase: "running",
    from,
    to,
    started: 0,
    duration: OPEN_ZOOM_MS,
    reduced: false,
    viewport: from,
  };
  const mid = stepOpeningZoom(running, 800, null);
  assert.equal(mid.phase, "running");
  assert.ok(mid.viewport.zoom > from.zoom && mid.viewport.zoom < to.zoom);
  for (const input of ["wheel", "pointer", "key", "control"] as const) {
    const stopped = stepOpeningZoom(mid, 900, input);
    assert.equal(stopped.phase, "cancelled");
    assert.equal(stopped.viewport, mid.viewport);
  }
  const reduced = stepOpeningZoom({ ...running, reduced: true }, 0, null);
  assert.equal(reduced.phase, "done");
  assert.equal(reduced.viewport, to);
  const done = stepOpeningZoom(running, OPEN_ZOOM_MS, null);
  assert.equal(done.phase, "done");
  assert.equal(done.viewport, to);
});

test("a pinned shell is left out of the position write when another shell is dragged", async () => {
  const { moveBuilderFrame } = await import("./estimate-builder-hierarchy.ts");
  const writes: unknown[][] = [];
  const shells = [
    { id: 1, zone_id: 1, sort_order: 0, pos_x: 10, pos_y: 20 },
    { id: 2, zone_id: 1, sort_order: 1, pos_x: 30, pos_y: 20 },
  ];
  const q = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("from estimate_builder_shells")) return shells;
    if (sql.includes("from estimate_builder_zones")) return [{ id: 1, pos_x: 0, pos_y: 0 }];
    if (sql.includes("estimate_builder_flow_links")) return [];
    if (sql.trimStart().startsWith("update") || sql.trimStart().startsWith("delete") || sql.trimStart().startsWith("insert")) {
      writes.push(params);
    }
    return [];
  };
  await moveBuilderFrame(q as never, {
    userId: "person-a",
    projectId: 4,
    kind: "shell",
    id: 1,
    x: 400,
    y: 80,
    still: [{ kind: "shell", id: 2 }],
  });
  assert.equal(
    writes.some((params) => params[2] === 2),
    false,
  );
  assert.equal(
    writes.some((params) => params[2] === 1),
    true,
  );
});

test("the canvas keeps the drag paint path, the zoom labels, and the opening animation on the viewport", () => {
  const canvas = readFileSync(new URL("../components/estimate-builder-canvas.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../components/estimate-builder.tsx", import.meta.url), "utf8");
  assert.match(canvas, /queueDragPaint/);
  assert.match(canvas, /dragTransform/);
  assert.match(canvas, /paintPlan/);
  assert.match(canvas, /stepOpeningZoom/);
  assert.match(canvas, /viewportTransform/);
  assert.match(canvas, /requestAnimationFrame/);
  assert.match(canvas, /grabbedFrameId/);
  assert.match(canvas, /data-drag-handle/);
  assert.match(canvas, /data-frame-pin/);
  assert.match(canvas, /data-resize-handle/);
  assert.match(canvas, /builder-context-menu|BuilderContextMenu/);
  assert.match(canvas, /copyDragModifier/);
  assert.match(canvas, /onContextMenu/);
  assert.match(canvas, /elevateNodesOnSelect=\{false\}/);
  assert.match(canvas, /aria-label="Overview"/);
  assert.match(canvas, /aria-label="Zoom in"/);
  assert.match(canvas, /aria-label="Zoom out"/);
  assert.match(canvas, /aria-label="Fit view"/);
  assert.doesNotMatch(canvas, /setDrag/);
  assert.doesNotMatch(canvas, /onPointerMove[\s\S]{0,500}setHold/);
  assert.match(css, /\.builder-flow \.react-flow__node\.builder-container \{\s*pointer-events: none;/);
  assert.match(css, /\.builder-flow \.builder-zoom button:hover/);
  assert.match(desk, /BuilderDock/);
  assert.match(desk, /readDocks|useBuilderDocks/);
});
