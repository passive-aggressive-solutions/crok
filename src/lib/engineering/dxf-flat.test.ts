import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildFlatScene, fitView, paintFlatScene, zoomAt, type Canvas2D, type FlatScene } from "./dxf-flat.ts";
import { sanitizeDxfForViewer } from "./dxf-sanitize.ts";

const synthetic = readFileSync(new URL("./fixtures/basic-view-synthetic.dxf", import.meta.url), "utf8");
const libredwg = readFileSync(new URL("./fixtures/libredwg-mleader-attrib.dxf", import.meta.url), "utf8");
const textSample = readFileSync(new URL("./fixtures/text-sample.dxf", import.meta.url), "utf8");

function recorder() {
  const calls: string[] = [];
  const strokes: string[] = [];
  const fills: string[] = [];
  const ctx: Canvas2D = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    fillRect: () => calls.push("fillRect"),
    beginPath: () => calls.push("beginPath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    closePath: () => calls.push("closePath"),
    stroke: () => strokes.push(String(ctx.strokeStyle)),
    fill: () => fills.push(String(ctx.fillStyle)),
  };
  return { ctx, calls, strokes, fills };
}

function segmentsOf(flat: FlatScene, color: string): number[][] {
  const out: number[][] = [];
  for (const group of flat.groups) {
    if (group.color !== color) continue;
    for (let i = 0; i < group.lines.length; i += 4) out.push(Array.from(group.lines.slice(i, i + 4)));
  }
  return out;
}

describe("basic drawing view without WebGL", () => {
  it("flattens lines, arcs, a filled solid, and rotated block inserts", async () => {
    const flat = await buildFlatScene(synthetic);
    assert.ok(flat.bounds);
    const b = flat.bounds!;
    assert.ok(Math.abs(b.maxX - b.minX - 100) < 1e-3, "frame width");
    assert.ok(Math.abs(b.maxY - b.minY - 60) < 1e-3, "frame height");
    assert.ok(flat.triangles >= 1, "the SOLID is filled");
    assert.ok(flat.segments > 4 + 8 + 16, "frame, two boxes, a circle and an arc");
    assert.deepEqual(new Set(flat.layers.map((layer) => layer.name)), new Set(["0", "FRAME", "PARTS"]));
    assert.equal(flat.layers.find((layer) => layer.name === "FRAME")?.color, "#0000ff");

    // Frame on layer FRAME, color 5 by layer.
    assert.equal(segmentsOf(flat, "#0000ff").length, 4);
    // Box inserted at (40, 5), scale 2, rotated 30 degrees, color 3 by block: corner (10, 0) lands at (57.32, 15).
    const green = segmentsOf(flat, "#00ff00");
    assert.equal(green.length, 4);
    const wx = 40 + 20 * Math.cos(Math.PI / 6) + b.minX;
    const wy = 5 + 20 * Math.sin(Math.PI / 6) + b.minY;
    const near = (x: number, y: number) => Math.abs(x - wx) < 1e-3 && Math.abs(y - wy) < 1e-3;
    assert.ok(green.some(([x1, y1, x2, y2]) => near(x1!, y1!) || near(x2!, y2!)), "rotated corner");
    // The second insert takes color 4 by block and is not rotated.
    assert.equal(segmentsOf(flat, "#00ffff").length, 4);
  });

  it("draws the LibreDWG fixture after the viewer sanitizer", async () => {
    const safe = sanitizeDxfForViewer(libredwg);
    assert.equal(safe.ok, true);
    const flat = await buildFlatScene(safe.text);
    assert.ok(flat.segments > 0);
  });

  it("paints every group, and skips a hidden layer", async () => {
    const flat = await buildFlatScene(synthetic);
    const view = fitView(flat.bounds, 800, 400);
    const all = recorder();
    paintFlatScene(all.ctx, flat, view, 800, 400, new Set());
    assert.ok(all.strokes.includes("#0000ff"));
    assert.ok(all.fills.includes("#ff0000"), "the solid is filled in layer color");
    const hidden = recorder();
    paintFlatScene(hidden.ctx, flat, view, 800, 400, new Set(["FRAME"]));
    assert.ok(!hidden.strokes.includes("#0000ff"));
    assert.ok(hidden.strokes.includes("#00ff00"));
  });

  it("fits with a margin and zooms about the pointer", () => {
    const view = fitView({ minX: 0, maxX: 100, minY: 0, maxY: 50 }, 1000, 1000, 0);
    assert.deepEqual(view, { cx: 50, cy: 25, scale: 10 });
    const zoomed = zoomAt(view, 2, 0, 0, 1000, 1000);
    // The world point under the top left pixel stays there.
    const wx = (v: typeof view) => v.cx + (0 - 500) / v.scale;
    const wy = (v: typeof view) => v.cy - (0 - 500) / v.scale;
    assert.ok(Math.abs(wx(zoomed) - wx(view)) < 1e-9);
    assert.ok(Math.abs(wy(zoomed) - wy(view)) < 1e-9);
    assert.equal(zoomed.scale, 20);
    assert.deepEqual(fitView(null, 100, 100), { cx: 0, cy: 0, scale: 1 });
  });

  it("draws a layer the DXF marks frozen and off", async () => {
    const text = `0
SECTION
2
TABLES
0
TABLE
2
LAYER
70
2
0
LAYER
2
0
70
0
62
7
0
LAYER
2
HIDDEN
70
1
62
-1
0
ENDTAB
0
ENDSEC
0
SECTION
2
ENTITIES
0
LINE
8
HIDDEN
10
0
20
0
11
25
21
0
0
ENDSEC
0
EOF
`;
    const flat = await buildFlatScene(text);
    assert.ok(flat.layers.some((layer) => layer.name === "HIDDEN"));
    const hidden = flat.groups.filter((group) => group.layer === "HIDDEN");
    assert.ok(hidden.some((group) => group.lines.length >= 4), "the off layer still has its line");
    const view = fitView(flat.bounds, 200, 200);
    const drawn = recorder();
    paintFlatScene(drawn.ctx, flat, view, 200, 200, new Set());
    assert.ok(drawn.strokes.length > 0);
  });

  it("draws TEXT and MTEXT when Liberation Sans is loaded, and skips them without a font", async () => {
    const blank = await buildFlatScene(textSample, []);
    assert.equal(blank.triangles, 0);
    assert.equal(blank.segments, 1);
    assert.ok(blank.bounds && blank.bounds.maxY === 0, "without a font the bounds are only the line");

    const drawn = await buildFlatScene(textSample);
    assert.ok(drawn.triangles > 0, "glyph triangles from Liberation Sans");
    assert.equal(drawn.segments, 1);
    assert.ok(drawn.bounds && drawn.bounds.maxY > 20, "text raises the bounds above the line");
  });
});
