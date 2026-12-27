import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("kept office editors stay laid out while hidden, so the canvas keeps its size", () => {
  const keep = read("src/components/office-keep.tsx");
  const desk = read("src/components/office-desk.tsx");
  // The overlay and the office kinds inside it: hidden with visibility, not display.
  assert.match(keep, /invisible pointer-events-none/);
  assert.match(keep, /absolute inset-0 flex min-h-0 flex-col invisible pointer-events-none/);
  assert.doesNotMatch(keep, /: "hidden"/);
  // Inactive desk tabs keep the active tab's absolute box.
  assert.match(desk, /"absolute inset-0 flex min-h-0 flex-col invisible pointer-events-none"/);
  assert.doesNotMatch(desk, /flex min-h-0 flex-col" : "hidden"/);
  // Hidden editors are inert and hidden from assistive tech.
  assert.match(keep, /inert=/);
  assert.match(desk, /inert=/);
});

test("the repaint nudge resizes the frame by 1 px and restores it without reloading", () => {
  const helper = read("src/lib/office-repaint.ts");
  assert.match(helper, /calc\(100% - 1px\)/);
  assert.match(helper, /requestAnimationFrame/);
  assert.match(helper, /pending\.has\(frame\)/);
  assert.doesNotMatch(helper, /\.src\s*=|location\.reload|destroyEditor/);
  const keep = read("src/components/office-keep.tsx");
  const desk = read("src/components/office-desk.tsx");
  assert.match(keep, /visibilitychange/);
  assert.match(keep, /addEventListener\("focus"/);
  assert.match(keep, /scheduleOfficeRepaint/);
  assert.match(desk, /scheduleOfficeRepaint/);
});
