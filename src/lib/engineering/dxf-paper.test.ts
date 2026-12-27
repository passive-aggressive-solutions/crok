import assert from "node:assert/strict";
import { describe, it } from "node:test";
import DxfParser from "dxf-viewer/src/parser/DxfParser.js";
import { buildFlatScene } from "./dxf-flat.ts";
import { placeModelInPaper } from "./dxf-paper.ts";
import { sanitizeDxfForViewer } from "./dxf-sanitize.ts";

/**
 * Sheet border is the paper-space line y = 8.
 * The layout viewport maps model (0, 14) to paper (0, 4.5): scale 10/20, view center (0, 5).
 * A one-to-one viewport must not move anything.
 */
function dxf(entities: string, blocks = ""): string {
  return `0
SECTION
2
HEADER
9
$ACADVER
1
AC1027
9
$EXTMIN
10
0
20
0
9
$EXTMAX
10
20
20
16
0
ENDSEC
0
SECTION
2
BLOCKS
${blocks}0
ENDSEC
0
SECTION
2
ENTITIES
${entities}0
ENDSEC
0
EOF
`;
}

/** Paper center (0, 0), size 10 by 10, view center (0, 5), view height 20. Scale is 1/2. */
function viewport(extra = ""): string {
  return `0
VIEWPORT
8
0
67
1
10
0
20
0
40
10
41
10
12
0
22
5
45
20
68
2
69
2
${extra}`;
}

function border(): string {
  return `0
LINE
8
BORDER
67
1
10
-4
20
8
11
4
21
8
`;
}

function modelText(text: string, x: number, y: number, x2?: number, y2?: number): string {
  let body = `0
TEXT
8
NOTES
10
${x}
20
${y}
40
1
1
${text}
`;
  if (x2 != null) {
    body += `11
${x2}
21
${y2 ?? y}
72
1
`;
  }
  return body;
}

function parse(text: string) {
  return new DxfParser().parseSync(text) as {
    entities: Array<Record<string, unknown>>;
    blocks?: Record<string, { entities?: Array<Record<string, unknown>> }>;
  };
}

function worldY(flat: Awaited<ReturnType<typeof buildFlatScene>>): { lines: number[]; textTop: number; textBottom: number } {
  const ox = flat.origin?.x ?? 0;
  const oy = flat.origin?.y ?? 0;
  const lines: number[] = [];
  let textTop = -Infinity;
  let textBottom = Infinity;
  for (const group of flat.groups) {
    for (let i = 0; i + 3 < group.lines.length; i += 4) {
      lines.push(group.lines[i + 1]! + oy, group.lines[i + 3]! + oy);
    }
    for (let i = 0; i + 1 < group.triangles.length; i += 2) {
      const y = group.triangles[i + 1]! + oy;
      if (y > textTop) textTop = y;
      if (y < textBottom) textBottom = y;
    }
  }
  return { lines, textTop, textBottom };
}

describe("layout viewport", () => {
  it("leaves model space alone when that is the saved view", () => {
    const text = dxf(`${modelText("STAY", 0, 14)}${viewport()}`).replace(
      "$ACADVER\n1\nAC1027\n",
      "$ACADVER\n1\nAC1027\n9\n$TILEMODE\n70\n1\n",
    );
    assert.equal(placeModelInPaper(text), text);
  });

  it("leaves a drawing with no layout viewport unchanged", () => {
    const text = dxf(modelText("STAY", 3, 4));
    assert.equal(placeModelInPaper(text), text);
  });

  it("leaves a one-to-one viewport unchanged", () => {
    const same = `0
VIEWPORT
8
0
67
1
10
5
20
6
40
10
41
8
12
5
22
6
45
8
68
2
69
2
`;
    const text = dxf(`${modelText("STAY", 12.25, 3)}${same}`);
    assert.equal(placeModelInPaper(text), text);
  });

  it("moves model text below the paper border and keeps paper text put", async () => {
    const paperNote = `0
TEXT
8
NOTES
67
1
10
3.25
20
9.25
40
0.5
1
PAPER
`;
    const raw = dxf(`${modelText("HI", 0, 14)}${viewport()}${border()}${paperNote}`);
    const before = await buildFlatScene(raw);
    const beforeBox = worldY(before);
    assert.ok(beforeBox.textBottom > 8, "without the viewport the model text is above the border");

    const placed = placeModelInPaper(raw);
    assert.equal(placeModelInPaper(placed), placed, "a second pass does not move the sheet again");
    const doc = parse(placed);
    const model = doc.entities.find((entity) => entity.type === "TEXT" && entity.text === "HI") as {
      startPoint: { x: number; y: number };
      textHeight: number;
    };
    const note = doc.entities.find((entity) => entity.type === "TEXT" && entity.text === "PAPER") as {
      startPoint: { x: number; y: number };
    };
    assert.ok(Math.abs(model.startPoint.x - 0) < 1e-6);
    assert.ok(Math.abs(model.startPoint.y - 4.5) < 1e-6);
    assert.ok(Math.abs(model.textHeight - 0.5) < 1e-6);
    assert.ok(Math.abs(note.startPoint.x - 3.25) < 1e-9);
    assert.ok(Math.abs(note.startPoint.y - 9.25) < 1e-9);

    const after = await buildFlatScene(placed);
    const box = worldY(after);
    assert.ok(box.lines.some((y) => Math.abs(y - 8) < 1e-6), "the paper border stays");
    assert.ok(box.textBottom < 8, "the model glyphs moved under the border");
    assert.ok(box.textTop > 8, "the paper note stayed above the border");

    const safe = sanitizeDxfForViewer(raw);
    assert.equal(safe.ok, true);
    assert.equal(safe.text, placed);
  });

  it("keeps a centered label on its alignment point after the move", () => {
    const raw = dxf(`${modelText("MID", 1, 14, 2, 14)}${viewport()}`);
    const doc = parse(placeModelInPaper(raw));
    const text = doc.entities.find((entity) => entity.text === "MID") as {
      startPoint: { x: number; y: number };
      endPoint: { x: number; y: number };
      halign: number;
    };
    assert.equal(text.halign, 1);
    assert.ok(Math.abs(text.startPoint.x - 0.5) < 1e-6);
    assert.ok(Math.abs(text.startPoint.y - 4.5) < 1e-6);
    assert.ok(Math.abs(text.endPoint.x - 1) < 1e-6);
    assert.ok(Math.abs(text.endPoint.y - 4.5) < 1e-6);
  });

  it("scales a block insert and leaves the block definition in local coordinates", () => {
    const block = `0
BLOCK
2
BOX
70
0
10
0
20
0
0
LINE
8
0
10
0
20
0
11
4
21
0
0
ENDBLK
`;
    const insert = `0
INSERT
8
0
2
BOX
10
10
20
14
41
2
42
2
50
0
`;
    const placed = placeModelInPaper(dxf(`${insert}${viewport()}`, block));
    const doc = parse(placed);
    const box = doc.blocks?.BOX?.entities?.find((entity) => entity.type === "LINE") as {
      vertices: Array<{ x: number; y: number }>;
    };
    assert.equal(box.vertices[0]?.x, 0);
    assert.equal(box.vertices[1]?.x, 4);
    const at = doc.entities.find((entity) => entity.type === "INSERT") as {
      position: { x: number; y: number };
      xScale: number;
      yScale: number;
    };
    assert.ok(Math.abs(at.position.x - 5) < 1e-6);
    assert.ok(Math.abs(at.position.y - 4.5) < 1e-6);
    assert.ok(Math.abs(at.xScale - 1) < 1e-6);
    assert.ok(Math.abs(at.yScale - 1) < 1e-6);
  });

  it("twists a model line into the layout", () => {
    const turned = `0
VIEWPORT
8
0
67
1
10
0
20
0
40
10
41
10
12
0
22
0
45
10
51
90
68
2
69
2
`;
    const line = `0
LINE
8
0
10
0
20
0
11
4
21
0
`;
    const doc = parse(placeModelInPaper(dxf(`${line}${turned}`)));
    const drawn = doc.entities.find((entity) => entity.type === "LINE") as {
      vertices: Array<{ x: number; y: number }>;
    };
    assert.ok(Math.abs(drawn.vertices[0]!.x) < 1e-6 && Math.abs(drawn.vertices[0]!.y) < 1e-6);
    assert.ok(Math.abs(drawn.vertices[1]!.x) < 1e-6);
    assert.ok(Math.abs(drawn.vertices[1]!.y - -4) < 1e-6);
  });

  it("draws one copy of the model in each layout viewport", () => {
    const second = `0
VIEWPORT
8
0
67
1
10
20
20
0
40
10
41
10
12
0
22
5
45
20
68
2
69
3
`;
    const line = `0
LINE
8
0
5
AA
10
0
20
14
11
2
21
14
`;
    const doc = parse(placeModelInPaper(dxf(`${line}${viewport()}${second}`)));
    const lines = doc.entities.filter((entity) => entity.type === "LINE") as Array<{
      vertices: Array<{ x: number; y: number }>;
    }>;
    assert.equal(lines.length, 2);
    const ys = lines.map((entity) => entity.vertices[0]!.y).sort((a, b) => a - b);
    assert.ok(Math.abs(ys[0]! - 4.5) < 1e-6);
    assert.ok(Math.abs(ys[1]! - 4.5) < 1e-6);
    const xs = lines.map((entity) => entity.vertices[0]!.x).sort((a, b) => a - b);
    assert.ok(Math.abs(xs[0]!) < 1e-6);
    assert.ok(Math.abs(xs[1]! - 20) < 1e-6);
  });
});
