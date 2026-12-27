import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import DxfParser from "dxf-viewer/src/parser/DxfParser.js";
import { DxfScene } from "dxf-viewer/src/DxfScene.js";
import { sanitizeDxfForViewer } from "./dxf-sanitize.ts";

const fixture = readFileSync(new URL("./fixtures/libredwg-mleader-attrib.dxf", import.meta.url), "utf8");

type Parsed = { entities?: { type: string }[] };

async function draw(text: string): Promise<{ batches: number; vertices: number }> {
  const parsed = new DxfParser().parseSync(text) as Parsed;
  const scene = new DxfScene({}) as { scene?: { batches?: unknown[]; vertices?: { byteLength: number } }; Build: (dxf: Parsed, fonts: unknown[]) => Promise<void> };
  await scene.Build(parsed, []);
  return { batches: scene.scene?.batches?.length ?? 0, vertices: scene.scene?.vertices?.byteLength ?? 0 };
}

describe("LibreDWG preview drawing", () => {
  it("draws a LibreDWG DXF that contains a multileader and a block attribute", async () => {
    assert.match(fixture, /LibreDWG 0\.13\.4/);
    assert.match(fixture, /\nMULTILEADER\n/);
    assert.match(fixture, /\nATTRIB\n/);
    assert.match(fixture, /\nINSERT\n/);
    const parsed = new DxfParser().parseSync(fixture) as Parsed;
    assert.ok(parsed.entities?.some((entity) => entity.type === "ATTRIB"));
    assert.ok(parsed.entities?.some((entity) => entity.type === "LINE"));
    const drawn = await draw(fixture);
    assert.ok(drawn.batches > 0);
    assert.ok(drawn.vertices > 0);
    assert.equal(sanitizeDxfForViewer(fixture).skipped, 0);
  });

  it("skips a stale attribute and still draws the line", async () => {
    const broken = fixture.replace(
      "0\nENDSEC\n0\nEOF\n",
      "0\nATTRIB\n8\n0\n10\n1.0\n1\nSTALE\n0\nENDSEC\n0\nEOF\n",
    );
    assert.throws(() => new DxfParser().parseSync(broken), /Expected code for point value/);
    const safe = sanitizeDxfForViewer(broken);
    assert.equal(safe.ok, true);
    assert.ok(safe.skipped >= 1);
    assert.match(safe.text, /\nATTRIB\n/);
    assert.match(safe.text, /\nLINE\n/);
    assert.match(safe.text, /\nMULTILEADER\n/);
    const drawn = await draw(safe.text);
    assert.ok(drawn.batches > 0);
    assert.ok(drawn.vertices > 0);
  });

  it("turns LibreDWG's negative layer colors back on", () => {
    const libredwg = `999
LibreDWG 0.13.4
0
SECTION
2
TABLES
0
TABLE
2
LAYER
70
     1
0
LAYER
2
0
70
     0
62
    -7
6
Continuous
0
ENDTAB
0
ENDSEC
0
EOF
`;
    const safe = sanitizeDxfForViewer(libredwg);
    const parsed = new DxfParser().parseSync(safe.text) as { tables?: { layer?: { layers?: Record<string, { visible?: boolean; colorIndex?: number }> } } };
    assert.equal(parsed.tables?.layer?.layers?.["0"]?.visible, true);
    assert.equal(parsed.tables?.layer?.layers?.["0"]?.colorIndex, 7);
    const authored = libredwg.replace("999\nLibreDWG 0.13.4\n", "");
    const left = sanitizeDxfForViewer(authored);
    const off = new DxfParser().parseSync(left.text) as { tables?: { layer?: { layers?: Record<string, { visible?: boolean }> } } };
    assert.equal(off.tables?.layer?.layers?.["0"]?.visible, false);
    const frozen = libredwg.replace(
      "2\n0\n70\n     0\n62\n    -7\n",
      "2\n0\n70\n     0\n62\n    -7\n0\nLAYER\n2\nOFF\n70\n     1\n62\n    -3\n",
    );
    const cleared = sanitizeDxfForViewer(frozen);
    const layers = new DxfParser().parseSync(cleared.text) as {
      tables?: { layer?: { layers?: Record<string, { visible?: boolean; frozen?: boolean; colorIndex?: number }> } };
    };
    assert.equal(layers.tables?.layer?.layers?.OFF?.frozen, false);
    assert.equal(layers.tables?.layer?.layers?.OFF?.visible, true);
    assert.equal(layers.tables?.layer?.layers?.OFF?.colorIndex, 3);
  });

  it("replaces a header the parser cannot read and keeps the line", () => {
    const text = "0\nSECTION\n2\nHEADER\n9\n$EXTMIN\n20\n1.0\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDSEC\n0\nEOF\n";
    assert.throws(() => new DxfParser().parseSync(text));
    const safe = sanitizeDxfForViewer(text);
    assert.equal(safe.ok, true);
    assert.match(safe.text, /\$ACADVER/);
    const parsed = new DxfParser().parseSync(safe.text) as Parsed;
    assert.ok(parsed.entities?.some((entity) => entity.type === "LINE"));
  });
});
