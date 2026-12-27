import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffDxf, diffDxfEntities, parseDxfEntities, type DxfEntity } from "./dxf-diff.ts";
import { sampleDrawings } from "./load-seed.ts";

function line(handle: string, x2: number, layer = "A-WALL"): string {
  return `0\nLINE\n5\n${handle}\n8\n${layer}\n10\n0\n20\n0\n30\n0\n11\n${x2}\n21\n0\n31\n0\n`;
}

function dxf(entities: string): string {
  return `0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
}

function kinds(textA: string, textB: string) {
  return diffDxf(textA, textB).map((row) => row.kind);
}

describe("dxf entity diff", () => {
  it("reads a generated sample and keeps line, circle, and text", () => {
    const sample = sampleDrawings(10).find((row) => row.kind === "dxf");
    assert.ok(sample);
    const entities = parseDxfEntities(sample.bytes.toString("utf8"));
    assert.ok(entities.some((entity) => entity.type === "LINE" && entity.layer === "A-WALL"));
    assert.ok(entities.some((entity) => entity.type === "CIRCLE"));
    assert.ok(entities.some((entity) => entity.type === "TEXT"));
  });

  it("treats two identical drawings as unchanged", () => {
    const text = dxf(line("1A", 10) + line("1B", 20));
    const rows = diffDxf(text, text);
    assert.deepEqual(kinds(text, text), ["unchanged", "unchanged"]);
    assert.equal(rows.every((row) => row.kind === "unchanged"), true);
  });

  it("marks a missing entity removed and a new entity added", () => {
    const left = dxf(line("1A", 10));
    const right = dxf(line("1A", 10) + line("1C", 30));
    assert.deepEqual(kinds(left, right), ["unchanged", "added"]);
    assert.deepEqual(kinds(right, left), ["unchanged", "removed"]);
  });

  it("marks the same handle with new geometry as changed", () => {
    const rows = diffDxf(dxf(line("1A", 10)), dxf(line("1A", 40)));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.kind, "changed");
    assert.equal(rows[0]!.handle, "1A");
    assert.notEqual(rows[0]!.geometry, rows[0]!.previous);
    assert.equal(rows[0]!.previousDraw?.kind, "line");
    assert.equal(rows[0]!.draw.kind, "line");
  });

  it("matches entities that have no handle by type and geometry", () => {
    const bare = (x2: number) => `0\nLINE\n8\nA-WALL\n10\n0\n20\n0\n11\n${x2}\n21\n0\n`;
    const same = diffDxf(dxf(bare(10) + bare(12)), dxf(bare(12) + bare(10)));
    assert.equal(same.every((row) => row.kind === "unchanged"), true);
    const moved = diffDxf(dxf(bare(10)), dxf(bare(15)));
    assert.deepEqual(
      moved.map((row) => row.kind).sort(),
      ["added", "removed"],
    );
  });

  it("does not pair different handles that share a shape", () => {
    const rows = diffDxf(dxf(line("AA", 10)), dxf(line("BB", 10)));
    assert.deepEqual(
      rows.map((row) => row.kind).sort(),
      ["added", "removed"],
    );
  });

  it("keeps a layer change on the same handle as changed", () => {
    const rows = diffDxfEntities(
      parseDxfEntities(dxf(line("1A", 10, "A-WALL"))),
      parseDxfEntities(dxf(line("1A", 10, "E-POWR"))),
    );
    assert.equal(rows[0]!.kind, "changed");
    assert.equal(rows[0]!.layer, "E-POWR");
  });

  it("ignores the header and still diffs entities", () => {
    const withHeader = `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1027\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${line("1A", 10)}0\nENDSEC\n0\nEOF\n`;
    const entities = parseDxfEntities(withHeader);
    assert.equal(entities.length, 1);
    assert.equal(entities[0]!.type, "LINE");
    const typed: DxfEntity[] = entities;
    assert.equal(diffDxfEntities(typed, typed)[0]!.kind, "unchanged");
  });
});
