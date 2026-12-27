import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { diffFlatScenes, overlayWords } from "./dxf-compare.ts";
import { buildFlatScene, type FlatScene } from "./dxf-flat.ts";

const synthetic = readFileSync(new URL("./fixtures/basic-view-synthetic.dxf", import.meta.url), "utf8");

const older = `0
SECTION
2
ENTITIES
0
LINE
8
0
10
0
20
0
11
10
21
0
0
ENDSEC
0
EOF
`;

describe("compare uses the flattened scene", () => {
  it("labels geometry that is only on the newer side as Only in B", async () => {
    const a = await buildFlatScene(older);
    const b = await buildFlatScene(synthetic);
    const forward = diffFlatScenes(a, b);
    const onlyB = forward.filter((part) => part.kind === "onlyB");
    const onlyA = forward.filter((part) => part.kind === "onlyA");
    assert.ok(onlyB.some((part) => part.triangles.length > 0), "the filled shape on B is added");
    assert.ok(onlyB.some((part) => part.lines.length > 0), "block inserts on B are added");
    assert.equal(onlyA.some((part) => part.triangles.length > 0), false);
    assert.equal(overlayWords("onlyB"), "Only in B");
    assert.equal(overlayWords("onlyA"), "Only in A");
    const backward = diffFlatScenes(b, a);
    assert.ok(backward.some((part) => part.kind === "onlyA" && part.triangles.length > 0));
    assert.equal(backward.some((part) => part.kind === "onlyB" && part.triangles.length > 0), false);
  });
});

/** The string-key diff this file used before the integer-hash keys, kept as the reference. */
function referenceDiff(older: FlatScene, newer: FlatScene): Map<string, number> {
  const q = (n: number) => String(Math.round(n * 1000) / 1000);
  const keys = (scene: FlatScene) => {
    const out = new Map<string, number>();
    const bump = (key: string) => out.set(key, (out.get(key) ?? 0) + 1);
    for (const g of scene.groups) {
      for (let i = 0; i + 3 < g.lines.length; i += 4) {
        const a = `${q(g.lines[i]!)},${q(g.lines[i + 1]!)}`;
        const b = `${q(g.lines[i + 2]!)},${q(g.lines[i + 3]!)}`;
        bump(`L|${g.layer}|${a < b ? `${a}|${b}` : `${b}|${a}`}`);
      }
      for (let i = 0; i + 5 < g.triangles.length; i += 6) {
        const pts = [0, 1, 2].map((k) => `${q(g.triangles[i + k * 2]!)},${q(g.triangles[i + k * 2 + 1]!)}`).sort();
        bump(`T|${g.layer}|${pts.join("|")}`);
      }
      for (let i = 0; i + 1 < g.points.length; i += 2) bump(`P|${g.layer}|${q(g.points[i]!)},${q(g.points[i + 1]!)}`);
    }
    return out;
  };
  const left = keys(older);
  const right = keys(newer);
  const tally = new Map<string, number>();
  const add = (bucket: string, n: number) => n > 0 && tally.set(bucket, (tally.get(bucket) ?? 0) + n);
  for (const [key, n] of left) {
    const both = Math.min(n, right.get(key) ?? 0);
    add(`both|${key.split("|")[0]}|${key.split("|")[1]}`, both);
    add(`onlyA|${key.split("|")[0]}|${key.split("|")[1]}`, n - both);
  }
  for (const [key, n] of right) add(`onlyB|${key.split("|")[0]}|${key.split("|")[1]}`, n - Math.min(n, left.get(key) ?? 0));
  return tally;
}

function countsOf(parts: ReturnType<typeof diffFlatScenes>): Map<string, number> {
  const out = new Map<string, number>();
  const add = (key: string, n: number) => n > 0 && out.set(key, (out.get(key) ?? 0) + n);
  for (const p of parts) {
    add(`${p.kind}|L|${p.layer}`, p.lines.length / 4);
    add(`${p.kind}|T|${p.layer}`, p.triangles.length / 6);
    add(`${p.kind}|P|${p.layer}`, p.points.length / 2);
  }
  return out;
}

/** A synthetic grid with text and block inserts. Nothing from a real drawing. */
function syntheticGrid(seed: number): string {
  const o: (string | number)[] = [0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 0, "ENDSEC"];
  o.push(0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 8, 0, 2, "STAMP", 70, 0, 10, 0, 20, 0, 30, 0, 3, "STAMP");
  for (let i = 0; i < 6; i += 1) o.push(0, "LINE", 8, 0, 10, i, 20, 0, 30, 0, 11, i, 21, 2, 31, 0);
  o.push(0, "ENDBLK", 8, 0, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  for (let i = 0; i < 400; i += 1) {
    const x = (i % 20) * 10;
    const y = Math.floor(i / 20) * 10;
    const nudge = (i * 7 + seed) % 31 === 0 ? 0.002 : 0;
    o.push(0, "LINE", 8, "GRID", 10, x, 20, y, 30, 0, 11, x + 9 + nudge, 21, y + 4, 31, 0);
    o.push(0, "LINE", 8, "GRID", 10, x + 9, 20, y + 4, 30, 0, 11, x, 21, y, 31, 0);
  }
  for (let i = 0; i < 30; i += 1) o.push(0, "TEXT", 8, "TAGS", 10, i * 12, 20, -20, 30, 0, 40, 2.5, 1, `T-${(i + seed) % 7}`);
  for (let i = 0; i < 40; i += 1) o.push(0, "INSERT", 8, "PARTS", 2, "STAMP", 10, i * 5, 20, 300 + (i % 3) * seed, 30, 0, 41, 1, 42, 1, 50, 0);
  o.push(0, "SOLID", 8, "PARTS", 10, 0, 20, 0, 30, 0, 11, 5, 21, 0, 31, 0, 12, 0, 22, 5, 32, 0, 13, 0, 23, 5, 33, 0);
  o.push(0, "ENDSEC", 0, "EOF");
  return `${o.join("\n")}\n`;
}

describe("integer-key diff", () => {
  it("matches the old string-key diff piece for piece on a synthetic grid with text and inserts", async () => {
    const a = await buildFlatScene(syntheticGrid(0));
    const b = await buildFlatScene(syntheticGrid(3));
    for (const [x, y] of [
      [a, b],
      [b, a],
      [a, a],
    ] as const) {
      assert.deepEqual(countsOf(diffFlatScenes(x, y)), referenceDiff(x, y));
    }
    const forward = countsOf(diffFlatScenes(a, b));
    assert.ok((forward.get("onlyA|L|GRID") ?? 0) > 0, "a 0.002 nudge is a change");
    assert.ok((forward.get("both|T|TAGS") ?? 0) > 0, "shared text glyphs match");
  });
});
