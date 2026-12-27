import assert from "node:assert/strict";
import { test } from "node:test";
import {
  loadZoomLink,
  mirroredView,
  parseZoomLink,
  saveZoomLink,
  serializeZoomLink,
  zoomLinkStorageKey,
} from "./compare-zoom.ts";

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    map,
  };
}

test("zoom link defaults to linked and only an explicit 0 unlinks", () => {
  assert.equal(parseZoomLink(null), true);
  assert.equal(parseZoomLink(""), true);
  assert.equal(parseZoomLink("garbage"), true);
  assert.equal(parseZoomLink("1"), true);
  assert.equal(parseZoomLink("0"), false);
  assert.equal(serializeZoomLink(true), "1");
  assert.equal(serializeZoomLink(false), "0");
});

test("the choice is kept per person", () => {
  const store = memory();
  assert.equal(loadZoomLink(store, "doug"), true);
  saveZoomLink(store, "doug", false);
  assert.equal(loadZoomLink(store, "doug"), false);
  assert.equal(loadZoomLink(store, "sam"), true);
  assert.notEqual(zoomLinkStorageKey("doug"), zoomLinkStorageKey("sam"));
  saveZoomLink(store, "doug", true);
  assert.equal(loadZoomLink(store, "doug"), true);
});

test("a mirrored view lands on the same drawing coordinate when the origins differ", () => {
  const from = { x: 100, y: 50 };
  const to = { x: 10, y: 20 };
  const view = mirroredView({ x: 5, y: 6, width: 300 }, from, to);
  assert.deepEqual(view, { x: 95, y: 36, width: 300 });
  // Same point in drawing space on both sides.
  assert.equal(view.x + to.x, 5 + from.x);
  assert.equal(view.y + to.y, 6 + from.y);
  assert.deepEqual(mirroredView({ x: 1, y: 2, width: 3 }, { x: 0, y: 0 }, { x: 0, y: 0 }), {
    x: 1,
    y: 2,
    width: 3,
  });
});
