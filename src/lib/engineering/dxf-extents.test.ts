import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildFlatScene, fitView } from "./dxf-flat.ts";
import {
  entityBounds,
  extentsForFit,
  guardedBounds,
  headerExtents,
  HEADER_SPAN_LIMIT,
  isValidBounds,
  shiftBounds,
} from "./dxf-extents.ts";

const synthetic = readFileSync(new URL("./fixtures/basic-view-synthetic.dxf", import.meta.url), "utf8");

function headerText(minX: number, minY: number, maxX: number, maxY: number): string {
  return `0
SECTION
2
HEADER
9
$EXTMIN
10
${minX}
20
${minY}
9
$EXTMAX
10
${maxX}
20
${maxY}
0
ENDSEC
0
EOF
`;
}

describe("drawing extents for Fit", () => {
  it("reads $EXTMIN and $EXTMAX from the header", () => {
    const box = headerExtents(headerText(-2, -1, 42, 24));
    assert.deepEqual(box, { minX: -2, maxX: 42, minY: -1, maxY: 24 });
    assert.equal(headerExtents("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n"), null);
    assert.equal(headerExtents(headerText(10, 10, 10, 20)), null);
  });

  it("drops a far-away stray vertex and keeps the sheet cluster", () => {
    const xs = [0, 0, 100, 100, 10, 20, 40, 80, 1e9];
    const ys = [0, 60, 0, 60, 10, 20, 30, 40, 1e9];
    const box = guardedBounds(xs, ys);
    assert.ok(box);
    assert.ok(box.maxX < 200 && box.maxY < 200);
    assert.ok(box.minX <= 0 && box.minY <= 0);
    assert.ok(box.maxX >= 100 && box.maxY >= 60);
  });

  it("keeps a title-block border just outside the dense parts", () => {
    const xs = [0, 100, 0, 100, ...Array.from({ length: 20 }, (_, i) => 40 + (i / 19) * 20)];
    const ys = [0, 0, 60, 60, ...Array.from({ length: 20 }, (_, i) => 20 + (i / 19) * 20)];
    const box = guardedBounds(xs, ys)!;
    assert.ok(box.minX <= 0 && box.maxX >= 100);
    assert.ok(box.minY <= 0 && box.maxY >= 60);
  });

  it("ignores a stale huge header and unions a reliable one", () => {
    const entity = { minX: 0, maxX: 100, minY: 0, maxY: 60 };
    assert.deepEqual(extentsForFit(entity, { minX: -1e6, maxX: 1e6, minY: -1e6, maxY: 1e6 }), entity);
    assert.ok(HEADER_SPAN_LIMIT >= 2);
    const header = { minX: -5, maxX: 105, minY: -5, maxY: 65 };
    assert.deepEqual(extentsForFit(entity, header), header);
    assert.deepEqual(extentsForFit(entity, { minX: 1000, maxX: 1100, minY: 1000, maxY: 1100 }), entity);
    assert.deepEqual(extentsForFit(null, header), header);
    assert.equal(extentsForFit(null, null), null);
    assert.equal(isValidBounds({ minX: 0, maxX: 0, minY: 0, maxY: 1 }), false);
  });

  it("fits the synthetic fixture so the frame stays in a short or tall viewport", async () => {
    const flat = await buildFlatScene(synthetic);
    const box = extentsForFit(entityBounds(flat), headerExtents(synthetic));
    assert.ok(box);
    assert.ok(Math.abs(box.maxX - box.minX - 100) < 1e-3, "frame width");
    assert.ok(Math.abs(box.maxY - box.minY - 60) < 1e-3, "frame height");
    const short = fitView(box, 870, 160, 0.08);
    const tall = fitView(box, 870, 640, 0.08);
    const visible = (view: typeof short, width: number, height: number) => {
      const minX = view.cx - width / 2 / view.scale;
      const maxX = view.cx + width / 2 / view.scale;
      const minY = view.cy - height / 2 / view.scale;
      const maxY = view.cy + height / 2 / view.scale;
      assert.ok(minX < box.minX && maxX > box.maxX, "full width with margin");
      assert.ok(minY < box.minY && maxY > box.maxY, "full height with margin");
    };
    visible(short, 870, 160);
    visible(tall, 870, 640);
    const origin = flat.origin ?? { x: 0, y: 0 };
    const shifted = shiftBounds(box, { x: -origin.x, y: -origin.y });
    assert.equal(shifted.minX, box.minX + origin.x);
  });
});
