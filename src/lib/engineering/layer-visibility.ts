/**
 * Layer visibility for the vault drawing viewer.
 * The list remembers which layers are hidden for one person and one file.
 * A name that is not in that list is visible, including a layer the file gained later.
 * Solo is a gesture: it shows one layer and can put the previous set back.
 * It is not stored. Reopening the file restores the hidden names only.
 */

export type LayerInfo = {
  name: string;
  /** Drawing color as #rrggbb, beside the name. The name is always shown too. */
  color: string;
};

export type LayerVisibility = {
  /** Names that are hidden. Order is the order they were turned off, or the file order for a solo. */
  hidden: readonly string[];
  /** The layer whose name was clicked, or null when the checkboxes are the whole story. */
  solo: string | null;
  /** Hidden names from before the current solo. Null when nothing is soloed. */
  before: readonly string[] | null;
};

export type LayerPainter = {
  show(name: string, on: boolean): void;
  render(): void;
};

/** The filter box is for a long list. Twenty-four names still fit in the grid. */
export const LAYER_FILTER_AFTER = 24;

const STORAGE_PREFIX = "crok-dwg-layers:";

export function showAllLayers(): LayerVisibility {
  return { hidden: [], solo: null, before: null };
}

export function hideAllLayers(names: readonly string[]): LayerVisibility {
  return { hidden: [...new Set(names)], solo: null, before: null };
}

export function isLayerVisible(state: LayerVisibility, name: string): boolean {
  return !state.hidden.includes(name);
}

export function visibleLayerCount(names: readonly string[], state: LayerVisibility): number {
  let count = 0;
  for (const name of names) if (isLayerVisible(state, name)) count += 1;
  return count;
}

export function layerButtonLabel(visible: number, total: number): string {
  return `Layers ${visible}/${total}`;
}

/** A checkbox edits the picture on screen and leaves solo, so the click matches the box. */
export function toggleLayer(state: LayerVisibility, name: string): LayerVisibility {
  const hidden = new Set(state.hidden);
  if (hidden.has(name)) hidden.delete(name);
  else hidden.add(name);
  return { hidden: [...hidden], solo: null, before: null };
}

/**
 * Clicking a name shows only that layer. Clicking the same name again puts the
 * previous set back. Clicking a different name moves the solo and keeps that set.
 */
export function soloLayer(state: LayerVisibility, name: string, names: readonly string[]): LayerVisibility {
  if (state.solo === name) {
    const have = new Set(names);
    return { hidden: (state.before ?? []).filter((item) => have.has(item)), solo: null, before: null };
  }
  const before = state.solo != null ? [...(state.before ?? [])] : [...state.hidden];
  return { hidden: names.filter((item) => item !== name), solo: name, before };
}

export function layersNeedFilter(count: number): boolean {
  return count > LAYER_FILTER_AFTER;
}

export function matchLayers<T extends { name: string }>(layers: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...layers];
  return layers.filter((layer) => layer.name.toLowerCase().includes(q));
}

/**
 * Columns that fit the popover's width cap. A long name takes a wider column,
 * so the grid uses fewer of them and the name is not clipped.
 */
export function layerColumnCount(names: readonly string[]): number {
  const count = names.length;
  if (count <= 1) return 1;
  const longest = names.reduce((max, name) => Math.max(max, name.length), 0);
  const columnPx = 52 + longest * 8;
  const budget = 320;
  const gap = 12;
  const fit = Math.max(1, Math.floor((budget + gap) / (columnPx + gap)));
  return Math.min(count, fit);
}

/** RGB from the viewer, as #rrggbb. A missing color is white, which the viewer corrects. */
export function layerSwatch(color: number): string {
  const n = Number.isFinite(color) ? color : 0xffffff;
  return `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
}

export function layerStorageKey(userId: string, fileId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId)}\u0000${encodeURIComponent(fileId)}`;
}

export function serializeHidden(state: LayerVisibility): string {
  return JSON.stringify(state.hidden);
}

export function parseHidden(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

/** Drop saved names this file does not have. A name that was not saved stays visible. Solo is not restored. */
export function restoreVisibility(savedHidden: readonly string[], names: readonly string[]): LayerVisibility {
  const have = new Set(names);
  const hidden: string[] = [];
  const seen = new Set<string>();
  for (const name of savedHidden) {
    if (!have.has(name) || seen.has(name)) continue;
    seen.add(name);
    hidden.push(name);
  }
  return { hidden, solo: null, before: null };
}

export function readLayerVisibility(raw: string | null, names: readonly string[]): LayerVisibility {
  return restoreVisibility(parseHidden(raw), names);
}

type LayerStore = Pick<Storage, "getItem" | "setItem">;

export function writeLayerVisibility(storage: LayerStore, userId: string, fileId: string, state: LayerVisibility): void {
  storage.setItem(layerStorageKey(userId, fileId), serializeHidden(state));
}

export function loadLayerVisibility(storage: LayerStore, userId: string, fileId: string, names: readonly string[]): LayerVisibility {
  return readLayerVisibility(storage.getItem(layerStorageKey(userId, fileId)), names);
}

/** Show or hide each layer, then draw. ShowLayer on the WebGL viewer draws too; this draw is the one a button owes. */
export function paintLayers(painter: LayerPainter, names: readonly string[], state: LayerVisibility): void {
  for (const name of names) painter.show(name, isLayerVisible(state, name));
  painter.render();
}
