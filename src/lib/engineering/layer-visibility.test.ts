import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  hideAllLayers,
  isLayerVisible,
  layerButtonLabel,
  layerColumnCount,
  layerStorageKey,
  layersNeedFilter,
  loadLayerVisibility,
  matchLayers,
  paintLayers,
  showAllLayers,
  soloLayer,
  toggleLayer,
  visibleLayerCount,
  writeLayerVisibility,
  type LayerVisibility,
} from "./layer-visibility.ts";

const NAMES = ["0", "1", "TEXT", "DIM"] as const;

function memory() {
  const mem = new Map<string, string>();
  return {
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => {
      mem.set(key, value);
    },
  };
}

function visible(state: LayerVisibility, names: readonly string[] = NAMES): string[] {
  return names.filter((name) => isLayerVisible(state, name));
}

describe("vault layer visibility", () => {
  it("toggles one layer, and a checkbox leaves solo", () => {
    let state = showAllLayers();
    state = toggleLayer(state, "TEXT");
    assert.deepEqual(visible(state), ["0", "1", "DIM"]);
    assert.equal(state.solo, null);
    state = toggleLayer(state, "TEXT");
    assert.deepEqual(visible(state), ["0", "1", "TEXT", "DIM"]);

    const soloed = soloLayer(showAllLayers(), "TEXT", NAMES);
    const turnedOff = toggleLayer(soloed, "TEXT");
    assert.equal(turnedOff.solo, null);
    assert.deepEqual(visible(turnedOff), []);
    const turnedOn = toggleLayer(soloed, "0");
    assert.equal(turnedOn.solo, null);
    assert.deepEqual(visible(turnedOn), ["0", "TEXT"]);
  });

  it("shows every layer or none of them", () => {
    const names = [...NAMES];
    const all = showAllLayers();
    assert.equal(all.solo, null);
    assert.equal(visibleLayerCount(names, all), names.length);
    assert.deepEqual(visible(all), names);

    const none = hideAllLayers(names);
    assert.equal(none.solo, null);
    assert.equal(visibleLayerCount(names, none), 0);
    assert.deepEqual(visible(none), []);

    const afterSolo = showAllLayers();
    assert.equal(visibleLayerCount(names, afterSolo), names.length);
    assert.equal(visibleLayerCount(names, hideAllLayers(names)), 0);
  });

  it("solos a layer and the same click puts the previous set back", () => {
    let state = toggleLayer(showAllLayers(), "DIM");
    state = toggleLayer(state, "1");
    const saved = [...state.hidden];
    assert.deepEqual(visible(state), ["0", "TEXT"]);

    state = soloLayer(state, "TEXT", NAMES);
    assert.equal(state.solo, "TEXT");
    assert.deepEqual(visible(state), ["TEXT"]);

    state = soloLayer(state, "0", NAMES);
    assert.equal(state.solo, "0");
    assert.deepEqual(visible(state), ["0"]);
    assert.deepEqual([...(state.before ?? [])].sort(), [...saved].sort());

    state = soloLayer(state, "0", NAMES);
    assert.equal(state.solo, null);
    assert.equal(state.before, null);
    assert.deepEqual([...state.hidden].sort(), [...saved].sort());
    assert.deepEqual(visible(state), ["0", "TEXT"]);
  });

  it("restores a saved set per person and file, and a new layer stays visible", () => {
    const store = memory();
    const hidden: LayerVisibility = { hidden: ["TEXT", "GONE"], solo: "TEXT", before: ["0"] };
    writeLayerVisibility(store, "ada", "file-1", hidden);

    const restored = loadLayerVisibility(store, "ada", "file-1", ["0", "TEXT", "NEW"]);
    assert.equal(restored.solo, null);
    assert.equal(restored.before, null);
    assert.equal(isLayerVisible(restored, "0"), true);
    assert.equal(isLayerVisible(restored, "TEXT"), false);
    assert.equal(isLayerVisible(restored, "NEW"), true, "a layer the file gained is visible");
    assert.equal(isLayerVisible(restored, "GONE"), true, "a saved name this file does not have is ignored");

    const otherFile = loadLayerVisibility(store, "ada", "file-2", ["0", "TEXT"]);
    assert.deepEqual(visible(otherFile, ["0", "TEXT"]), ["0", "TEXT"]);
    const otherPerson = loadLayerVisibility(store, "bea", "file-1", ["0", "TEXT"]);
    assert.deepEqual(visible(otherPerson, ["0", "TEXT"]), ["0", "TEXT"]);
    assert.notEqual(layerStorageKey("ada", "file-1"), layerStorageKey("bea", "file-1"));
    assert.notEqual(layerStorageKey("ada", "file-1"), layerStorageKey("ada", "file-2"));

    store.setItem(layerStorageKey("ada", "file-1"), "{");
    assert.deepEqual(loadLayerVisibility(store, "ada", "file-1", ["0", "TEXT"]).hidden, []);
    store.setItem(layerStorageKey("ada", "file-1"), JSON.stringify({ hidden: ["0"] }));
    assert.deepEqual(loadLayerVisibility(store, "ada", "file-1", ["0"]).hidden, []);
    store.setItem(layerStorageKey("ada", "file-1"), "null");
    assert.deepEqual(loadLayerVisibility(store, "ada", "file-1", ["0"]).hidden, []);
  });

  it("draws after a layer change", () => {
    const calls: string[] = [];
    paintLayers(
      {
        show: (name, on) => calls.push(`show ${name} ${on}`),
        render: () => calls.push("render"),
      },
      ["0", "TEXT"],
      { hidden: ["TEXT"], solo: null, before: null },
    );
    assert.deepEqual(calls, ["show 0 true", "show TEXT false", "render"]);
  });

  it("names the button and offers a filter only when the list is long", () => {
    assert.equal(layerButtonLabel(3, 8), "Layers 3/8");
    assert.equal(layerButtonLabel(0, 4), "Layers 0/4");
    assert.equal(layersNeedFilter(24), false);
    assert.equal(layersNeedFilter(25), true);
    const layers = [{ name: "TEXT" }, { name: "TAGTEXT" }, { name: "0" }];
    assert.deepEqual(matchLayers(layers, "tag").map((layer) => layer.name), ["TAGTEXT"]);
    assert.deepEqual(matchLayers(layers, "  ").map((layer) => layer.name), ["TEXT", "TAGTEXT", "0"]);
    assert.ok(layerColumnCount(["0", "1", "3", "TEXT"]) >= 2);
    assert.equal(layerColumnCount(["THIS-LAYER-NAME-IS-VERY-LONG-INDEED"]), 1);
    assert.equal(layerColumnCount(["0"]), 1);
  });

  it("keeps the layer list in the shared popover and draws from the preview", () => {
    const ui = readFileSync(new URL("../../components/drawing-layers.tsx", import.meta.url), "utf8");
    const preview = readFileSync(new URL("../../components/drawing-preview.tsx", import.meta.url), "utf8");
    assert.match(ui, /<Popover/);
    assert.match(ui, /<Button/);
    assert.match(ui, /layerButtonLabel/);
    assert.doesNotMatch(ui, /overflow(-x|-y)?-(auto|scroll)/);
    assert.match(preview, /<DrawingLayers/);
    assert.match(preview, /paintLayers\(/);
    assert.match(preview, /viewerRef\.current\?\.Render\(\)/);
    assert.match(preview, /basicRef\.current\?\.Render\(\)/);
    assert.doesNotMatch(preview, /<label key=\{layer\.name\}/);
    assert.equal(preview.includes('type="checkbox"'), false);
    assert.equal(preview.includes("overflow-y-auto"), false);
    assert.equal(preview.includes("overflow-auto"), false);
  });
});
