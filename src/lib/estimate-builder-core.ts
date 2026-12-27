/**
 * Estimate builder rules. A drop copies the part or assembly defaults onto
 * the placed item. Later edits stay on that item. Links fill the next empty
 * sends_to slot and receives_from slot, five each. Save groups lines by
 * belongs_to and only rewrites lines this builder created.
 */
import { emptyLineHours, type LineHours } from "./catalog-line-hours.ts";
import { inspectSectionName, orderedSections, sectionNameKey } from "./estimate-sections-core.ts";

export const BUILDER_SLOT_COUNT = 5;
export const DEFAULT_LOAD_AMPS = 99;
export const LOAD_LINES_DRAFT_MESSAGE = "Load estimate lines is only for a draft estimate.";

/** Loaded blocks sit in section columns. The gap is wider than a canvas card. */
export const LOADED_ORIGIN = 28;
export const LOADED_COLUMN_STEP = 180;
export const LOADED_ROW_STEP = 96;
export const LOADED_BLOCK_W = 160;
export const LOADED_BLOCK_H = 72;

export type LoadType = "AC" | "DC";
export type Capability = { key: string; value: string };

export type BuilderAttributes = {
  belongsTo: string;
  powerZone: string;
  loadAmps: number;
  loadType: LoadType;
  qty: number;
  receives: string[];
  sends: string[];
  capabilities: Capability[];
};

export type BuilderItem = BuilderAttributes & {
  id: number;
  partId: number | null;
  sourceKind: "part" | "assembly";
  partNumber: string;
  name: string;
  x: number;
  y: number;
  unit: string;
  unitCost: number;
  shellId: number | null;
};

export type BuilderArea = { id: number; name: string; x: number; y: number; sortOrder: number; width: number | null; height: number | null };
export type BuilderSystem = { id: number; areaId: number; name: string; x: number; y: number; sortOrder: number; width: number | null; height: number | null };
export type BuilderZone = { id: number; systemId: number; name: string; x: number; y: number; sortOrder: number; width: number | null; height: number | null };
export type BuilderShell = {
  id: number;
  zoneId: number;
  sectionId: number | null;
  name: string;
  shellType: string;
  x: number;
  y: number;
  sortOrder: number;
  attributes: Capability[];
};
export type BuilderMuscleEntry = {
  id: number;
  itemId: number;
  source: "standalone" | "bucket";
  hours: number;
  qty: number;
  label: string;
};
export type BuilderMuscle = {
  id: number;
  shellId: number;
  laborKey: string;
  label: string;
  x: number;
  y: number;
  entries: BuilderMuscleEntry[];
};
export type BuilderFlowLink = { id: number; kind: "shell" | "system"; fromId: number; toId: number };
export type BuilderMuscleLink = { id: number; fromId: number; toId: number; complementPct: number };

export type BuilderLink = {
  id: number;
  fromId: number;
  toId: number;
  fromSlot: number;
  toSlot: number;
};

export type BuilderBoard = {
  items: BuilderItem[];
  links: BuilderLink[];
  areas: BuilderArea[];
  systems: BuilderSystem[];
  zones: BuilderZone[];
  shells: BuilderShell[];
  muscles: BuilderMuscle[];
  flowLinks: BuilderFlowLink[];
  muscleLinks: BuilderMuscleLink[];
  hint?: string;
};

export function emptyBuilderStructure(): Pick<
  BuilderBoard,
  "areas" | "systems" | "zones" | "shells" | "muscles" | "flowLinks" | "muscleLinks"
> {
  return { areas: [], systems: [], zones: [], shells: [], muscles: [], flowLinks: [], muscleLinks: [] };
}

export class BuilderRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuilderRuleError";
  }
}

export function blankSlots(): string[] {
  return Array.from({ length: BUILDER_SLOT_COUNT }, () => "");
}

export function cleanBuilderText(raw: unknown, max = 80): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function padSlots(values: readonly string[] | null | undefined): string[] {
  const out = blankSlots();
  const list = values ?? [];
  for (let i = 0; i < BUILDER_SLOT_COUNT; i += 1) out[i] = cleanBuilderText(list[i] ?? "");
  return out;
}

export function parseLoadType(raw: unknown): LoadType {
  return String(raw ?? "").trim().toUpperCase() === "DC" ? "DC" : "AC";
}

/** Stored defaults. A missing or junk number becomes the test default. */
export function coerceLoadAmps(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isFinite(n) || n < 0) return DEFAULT_LOAD_AMPS;
  return roundAmps(n);
}

export function cleanCapabilities(list: readonly Capability[] | null | undefined): Capability[] {
  const out: Capability[] = [];
  for (const row of list ?? []) {
    if (out.length >= BUILDER_SLOT_COUNT) break;
    const key = cleanBuilderText(row?.key);
    const value = cleanBuilderText(row?.value);
    if (!key && !value) continue;
    out.push({ key, value });
  }
  return out;
}

/** Independent copy. Editing the placed item does not change the part. */
export function attributesFromSource(source: Omit<BuilderAttributes, "qty"> & { qty?: number }): BuilderAttributes {
  return {
    belongsTo: cleanBuilderText(source.belongsTo),
    powerZone: cleanBuilderText(source.powerZone),
    loadAmps: coerceLoadAmps(source.loadAmps),
    loadType: parseLoadType(source.loadType),
    qty: coerceQty(source.qty),
    receives: padSlots(source.receives),
    sends: padSlots(source.sends),
    capabilities: cleanCapabilities(source.capabilities).map((row) => ({ key: row.key, value: row.value })),
  };
}

/** A missing or non-positive quantity is one. The column rejects zero. */
export function coerceQty(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(n * 10000) / 10000;
}

export function nextEmptySlot(values: readonly string[]): number | null {
  const slots = padSlots(values);
  const index = slots.findIndex((value) => value === "");
  return index < 0 ? null : index + 1;
}

export function itemLabel(partNumber: string, name: string): string {
  const number = partNumber.trim();
  if (number) return cleanBuilderText(number);
  return cleanBuilderText(name.trim() || "Item");
}

export type ConnectResult =
  | { ok: true; fromSlot: number; toSlot: number; sends: string[]; receives: string[] }
  | { ok: false; error: string };

export function connectItems(input: {
  fromId: number;
  toId: number;
  fromLabel: string;
  toLabel: string;
  sends: readonly string[];
  receives: readonly string[];
  existing: readonly { fromId: number; toId: number }[];
}): ConnectResult {
  if (input.fromId === input.toId) return { ok: false, error: "Draw the line to a different item." };
  if (input.existing.some((link) => link.fromId === input.fromId && link.toId === input.toId)) {
    return { ok: false, error: "That link is already drawn." };
  }
  const fromSlot = nextEmptySlot(input.sends);
  if (fromSlot == null) return { ok: false, error: "This item already sends to 5 places." };
  const toSlot = nextEmptySlot(input.receives);
  if (toSlot == null) return { ok: false, error: "That item already receives from 5 places." };
  const sends = padSlots(input.sends);
  const receives = padSlots(input.receives);
  sends[fromSlot - 1] = cleanBuilderText(input.toLabel);
  receives[toSlot - 1] = cleanBuilderText(input.fromLabel);
  return { ok: true, fromSlot, toSlot, sends, receives };
}

export function clearLinkSlots(
  sends: readonly string[],
  receives: readonly string[],
  fromSlot: number,
  toSlot: number,
): { sends: string[]; receives: string[] } {
  const nextSends = padSlots(sends);
  const nextReceives = padSlots(receives);
  if (fromSlot >= 1 && fromSlot <= BUILDER_SLOT_COUNT) nextSends[fromSlot - 1] = "";
  if (toSlot >= 1 && toSlot <= BUILDER_SLOT_COUNT) nextReceives[toSlot - 1] = "";
  return { sends: nextSends, receives: nextReceives };
}

/** Link slots whose text the edit cleared. */
export function clearedLinkSlots(before: readonly string[], after: readonly string[], slots: readonly number[]): number[] {
  const prev = padSlots(before);
  const next = padSlots(after);
  return slots.filter((slot) => slot >= 1 && slot <= BUILDER_SLOT_COUNT && prev[slot - 1] !== "" && next[slot - 1] === "");
}

export type ZoneTotal = { zone: string; ac: number; dc: number };

export function zoneTotals(
  items: readonly { powerZone: string; loadAmps: number; loadType: LoadType }[],
): ZoneTotal[] {
  const order: string[] = [];
  const byKey = new Map<string, ZoneTotal>();
  for (const item of items) {
    const zone = item.powerZone.trim() || "No zone";
    const key = zone.toLowerCase();
    let row = byKey.get(key);
    if (!row) {
      row = { zone, ac: 0, dc: 0 };
      byKey.set(key, row);
      order.push(key);
    }
    const amps = coerceLoadAmps(item.loadAmps);
    if (parseLoadType(item.loadType) === "DC") row.dc = roundAmps(row.dc + amps);
    else row.ac = roundAmps(row.ac + amps);
  }
  return order.map((key) => byKey.get(key)!);
}

export function formatAmps(n: number): string {
  const rounded = roundAmps(Number(n) || 0);
  return String(rounded);
}

export function placePoint(x: unknown, y: unknown): { x: number; y: number } {
  return { x: clampCoord(x), y: clampCoord(y) };
}

/** Where the Place button drops the next rectangle, so a phone tap still lands on the canvas. */
export function stackedPlacePoint(count: number): { x: number; y: number } {
  const col = count % 4;
  const row = Math.floor(count / 4) % 8;
  return { x: 28 + col * 170, y: 28 + row * 92 };
}

export function loadedBlocksOverlap(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return a.x < b.x + LOADED_BLOCK_W && a.x + LOADED_BLOCK_W > b.x && a.y < b.y + LOADED_BLOCK_H && a.y + LOADED_BLOCK_H > b.y;
}

/**
 * One column per section that has a line to load, in section sort order.
 * Blocks in a column share the same x and a fixed y step. A column that would
 * cover an existing block shifts down together so the step stays even.
 */
export function layoutLoadedLines(
  lines: readonly { id: number; section: string; sortOrder: number }[],
  sections: readonly { id: number; name: string; sortOrder: number }[],
  occupied: readonly { x: number; y: number }[] = [],
): { id: number; x: number; y: number }[] {
  const columnKeys: string[] = [];
  const seen = new Set<string>();
  for (const section of orderedSections(sections)) {
    const key = sectionNameKey(section.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    columnKeys.push(key);
  }
  const ordered = [...lines].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  for (const line of ordered) {
    const key = sectionNameKey(line.section) || "\0";
    if (seen.has(key)) continue;
    seen.add(key);
    columnKeys.push(key);
  }
  const used = columnKeys.filter((key) => ordered.some((line) => (sectionNameKey(line.section) || "\0") === key));
  const taken = occupied.map((point) => ({ x: point.x, y: point.y }));
  const placed: { id: number; x: number; y: number }[] = [];
  used.forEach((key, column) => {
    const group = ordered.filter((line) => (sectionNameKey(line.section) || "\0") === key);
    let shift = 0;
    let stack = group.map((line, row) => ({
      id: line.id,
      x: LOADED_ORIGIN + column * LOADED_COLUMN_STEP,
      y: LOADED_ORIGIN + row * LOADED_ROW_STEP,
    }));
    while (shift < 80 && stack.some((block) => taken.some((point) => loadedBlocksOverlap(block, point)))) {
      shift += 1;
      stack = stack.map((block) => ({ ...block, y: block.y + LOADED_ROW_STEP }));
    }
    placed.push(...stack);
    taken.push(...stack);
  });
  return placed;
}

export function builderCanChange(canEdit: boolean, locked: boolean): boolean {
  return canEdit && !locked;
}

export type SaveSection = { id: number; name: string; sortOrder: number };
export type SaveLine = {
  id: number;
  builderItemId: number | null;
  purchased: boolean;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  hours?: LineHours;
  priceList?: string | null;
};
export type SaveItem = {
  id: number;
  partId: number | null;
  belongsTo: string;
  partNumber: string;
  name: string;
  unit: string;
  unitCost: number;
  /** Block quantity. Omitted on older callers, which still write 1 or the line's qty. */
  qty?: number;
  hours?: LineHours;
  priceList?: string | null;
};
export type SaveWrite = {
  itemId: number;
  partId: number | null;
  lineId: number | null;
  sectionName: string;
  partNumber: string;
  description: string;
  unit: string;
  unitCost: number;
  qty: number;
  hours: LineHours;
  priceList: string | null;
};
export type SavePlan =
  | { ok: true; createSections: string[]; writes: SaveWrite[]; deleteLineIds: number[] }
  | { ok: false; error: string };

export function planBuilderSave(input: {
  items: readonly SaveItem[];
  sections: readonly SaveSection[];
  lines: readonly SaveLine[];
}): SavePlan {
  const sectionByKey = new Map<string, string>();
  for (const section of input.sections) {
    const key = sectionNameKey(section.name);
    if (!sectionByKey.has(key)) sectionByKey.set(key, section.name);
  }
  const createSections: string[] = [];
  const writes: SaveWrite[] = [];
  const keep = new Set<number>();

  for (const item of input.items) {
    const named = inspectSectionName(item.belongsTo);
    if (!named.ok) {
      return { ok: false, error: "Set belongs to on every placed item. That name becomes the section." };
    }
    const key = sectionNameKey(named.name);
    let sectionName = sectionByKey.get(key);
    if (!sectionName) {
      sectionName = named.name;
      sectionByKey.set(key, sectionName);
      createSections.push(sectionName);
    }
    const partNumber = item.partNumber.trim();
    const description = item.name.trim() || partNumber || "Item";
    const unit = item.unit.trim() || "ea";
    const unitCost = Number.isFinite(item.unitCost) ? item.unitCost : 0;
    const line = input.lines.find((row) => row.builderItemId === item.id);
    const qty =
      item.qty != null && Number.isFinite(item.qty) && item.qty > 0
        ? coerceQty(item.qty)
        : line && Number.isFinite(line.qty)
          ? line.qty
          : 1;
    const hours = item.hours ?? line?.hours ?? emptyLineHours();
    const priceList = item.priceList !== undefined ? item.priceList : (line?.priceList ?? null);
    const write: SaveWrite = {
      itemId: item.id,
      partId: item.partId,
      lineId: line?.id ?? null,
      sectionName: line && sectionNameKey(line.section) === key ? line.section : sectionName,
      partNumber: line && line.partNumber.trim() === partNumber ? line.partNumber : partNumber,
      description:
        line && (line.description.trim() || line.partNumber.trim() || "Item") === description ? line.description : description,
      unit: line && (line.unit.trim() || "ea") === unit ? line.unit : unit,
      unitCost: line && sameCost(line.unitCost, unitCost) ? line.unitCost : unitCost,
      qty,
      hours,
      priceList,
    };
    if (line?.purchased) {
      if (!saveWriteMatchesLine(line, write)) {
        return { ok: false, error: "A purchased line can't be changed from the builder." };
      }
      keep.add(line.id);
      continue;
    }
    writes.push(write);
    if (line) keep.add(line.id);
  }

  const deleteLineIds: number[] = [];
  for (const line of input.lines) {
    if (line.builderItemId == null) continue;
    if (keep.has(line.id)) continue;
    if (line.purchased) return { ok: false, error: "A purchased line is still tied to an item you removed." };
    deleteLineIds.push(line.id);
  }

  return { ok: true, createSections, writes, deleteLineIds };
}

/** True when Save would write the line's current section, text, quantity, cost, and hours. */
export function saveWriteMatchesLine(line: SaveLine, write: SaveWrite): boolean {
  return (
    line.id === write.lineId &&
    line.section === write.sectionName &&
    line.partNumber === write.partNumber &&
    line.description === write.description &&
    line.qty === write.qty &&
    line.unit === write.unit &&
    line.unitCost === write.unitCost &&
    sameHours(line.hours, write.hours) &&
    (line.priceList ?? null) === (write.priceList ?? null)
  );
}

function sameHours(stored: LineHours | undefined, next: LineHours): boolean {
  const left = stored ?? emptyLineHours();
  const keys = Object.keys(emptyLineHours()) as (keyof LineHours)[];
  return keys.every((key) => Math.abs((Number(left[key]) || 0) - (Number(next[key]) || 0)) < 1e-9);
}

function sameCost(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-6;
}

function roundAmps(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clampCoord(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-20000, Math.min(20000, Math.round(n)));
}
