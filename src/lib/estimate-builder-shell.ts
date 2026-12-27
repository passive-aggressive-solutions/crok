/**
 * Area, system, zone, and shell rules for the estimate builder.
 * Shell flow sets section order. A shell is a fixed tile on the canvas.
 * Labor stays in the shell's muscle rows and is edited from the shell dialog.
 * That dialog writes the Builder working copy. It does not write estimate lines.
 */
import { emptyLineHours, type LineHours } from "./catalog-line-hours.ts";
import { settleLayout, type LayoutNode } from "./estimate-builder-layout.ts";
import { sectionNameKey } from "./estimate-sections-core.ts";
import { LINE_HOUR_COLUMNS, roundHours, type LineHourKey } from "./line-hours-core.ts";

export const FLOW_DETACH_DISTANCE = 96;
export const FLOW_SNAP_DISTANCE = 72;
export const DEFAULT_COMPLEMENT_PCT = 50;
export const SHELL_ATTR_LIMIT = 12;
export const SHELL_FLOW_CYCLE = "Shell flow has a cycle. Break the loop before saving.";
export const SHELL_PARENT_HINT = "Change this shell's zone to match the other shell before they can link.";
export const SYSTEM_PARENT_HINT = "Change this system's area to match the other system before they can link.";
export const CATALOG_WRITE_MESSAGE = "Builder edits stay on this estimate. The catalog is unchanged.";

export const FRAME_ORIGIN = 24;
export const FRAME_PAD = 16;
export const FRAME_HEAD = 26;
export const SHELL_ITEM_W = 152;
export const SHELL_ITEM_H = 58;
export const SHELL_MUSCLE_W = 140;
export const SHELL_MUSCLE_H = 72;
export const SHELL_GAP = 40;
/** Fixed tile. The canvas does not grow a shell to fit parts or muscles. */
export const SHELL_TILE_W = 200;
export const SHELL_TILE_H = 132;
export const BUILDER_WORKING_COPY_NOTE = "Saved to the Builder working copy. Estimate lines are not changed.";
/** Lines with no estimate section. Not the Material cost tab. */
export const UNSECTIONED_SHELL_NAME = "Unsectioned";
export const ITEM_GAP = 14;
export const ZONE_GAP = 22;
export const MUSCLE_GAP = 8;

const HOUR_KEY_BY_LINE: Record<LineHourKey, string> = {
  engHours: "eng",
  engOtHours: "eng_ot",
  shopHours: "shop",
  suDbHours: "su_db",
  suDbOtHours: "su_db_ot",
  sbHours: "sb",
  sbOtHours: "sb_ot",
  shopWireHours: "shop_wire",
};

const HOUR_LABEL: Record<string, string> = {
  eng: "EN",
  eng_ot: "EN OT",
  shop: "SH",
  su_db: "SU/DB",
  su_db_ot: "SU/DB OT",
  sb: "SB",
  sb_ot: "SB OT",
  shop_wire: "WIRE",
  cad: "CAD",
};

const HOUR_SQL: Record<string, string> = {
  eng: "eng_hours",
  eng_ot: "eng_ot_hours",
  shop: "shop_hours",
  su_db: "su_db_hours",
  su_db_ot: "su_db_ot_hours",
  sb: "sb_hours",
  sb_ot: "sb_ot_hours",
  shop_wire: "shop_wire_hours",
};

const HOUR_ORDER = ["eng", "eng_ot", "shop", "su_db", "su_db_ot", "sb", "sb_ot", "shop_wire", "cad"];

export const SHELL_HOUR_FIELDS: readonly { key: string; label: string }[] = HOUR_ORDER.map((key) => ({
  key,
  label: HOUR_LABEL[key] ?? key,
}));

const NAMED_LABOR: { key: string; re: RegExp }[] = [
  { key: "su_db", re: /start[\s-]*up|su\s*\/?\s*db|debug/i },
  { key: "cad", re: /\bcad\b/i },
  { key: "shop_wire", re: /shop\s*wire|\bwire\b/i },
  { key: "eng_ot", re: /engineering\s*o\.?t|\beng\s*o\.?t\b/i },
  { key: "sb_ot", re: /stand\s*by\s*o\.?t|\bsb\s*ot\b/i },
  { key: "sb", re: /stand\s*by|\bsb\b/i },
  { key: "shop", re: /\bshop\b/i },
  { key: "eng", re: /engineer|engineering|\beng\b|controls/i },
];

const CATALOG_TABLE =
  /^(?:parts|price_lists|price_list_rows|price_list_row_hours|part_hours|part_builder_capabilities|tab_items|catalog_prices)$/i;

export type FlowNode = { id: string; sortOrder: number };
export type FlowEdge = { fromId: string; toId: string };
export type FlowOrder = { ok: true; ids: string[] } | { ok: false; error: string };

export type LaborHint = {
  unit?: string;
  section?: string;
  partSection?: string;
  partType?: string;
  priceList?: string | null;
  partNumber?: string;
  description?: string;
  laborRate?: boolean;
};

export type MuscleSourceItem = {
  id: number;
  sortOrder: number;
  unit: string;
  section: string;
  partSection?: string;
  partType?: string;
  priceList?: string | null;
  partNumber: string;
  description: string;
  laborRate?: boolean;
  qty: number;
  unitCost: number;
  loadAmps: number;
  loadType: "AC" | "DC";
  hours: LineHours;
};

export type MuscleEntry = {
  itemId: number;
  source: "standalone" | "bucket";
  hours: number;
  qty: number;
  label: string;
  laborKey: string;
};

export type MuscleDraft = {
  laborKey: string;
  label: string;
  entries: MuscleEntry[];
  totalHours: number;
};

export type ShellAttribute = { key: string; value: string };

export type Point = { x: number; y: number };

export function orderShellsByFlow(nodes: readonly FlowNode[], edges: readonly FlowEdge[]): FlowOrder {
  const byId = new Map<string, FlowNode>();
  for (const node of nodes) {
    if (!node.id || byId.has(node.id)) continue;
    byId.set(node.id, { id: node.id, sortOrder: finiteSort(node.sortOrder) });
  }
  const ids = [...byId.keys()];
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const id of ids) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }
  const seenEdge = new Set<string>();
  for (const edge of edges) {
    if (!byId.has(edge.fromId) || !byId.has(edge.toId) || edge.fromId === edge.toId) continue;
    const key = `${edge.fromId}\0${edge.toId}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    outgoing.get(edge.fromId)?.push(edge.toId);
    incoming.get(edge.toId)?.push(edge.fromId);
  }
  for (const id of ids) {
    outgoing.get(id)?.sort((a, b) => cmpNode(byId.get(a)!, byId.get(b)!));
    incoming.get(id)?.sort((a, b) => cmpNode(byId.get(a)!, byId.get(b)!));
  }
  if (hasCycle(ids, outgoing)) return { ok: false, error: SHELL_FLOW_CYCLE };

  const islandIds = ids.filter((id) => (outgoing.get(id)?.length ?? 0) === 0 && (incoming.get(id)?.length ?? 0) === 0);
  islandIds.sort((a, b) => cmpNode(byId.get(a)!, byId.get(b)!));
  const remaining = new Set(ids.filter((id) => !islandIds.includes(id)));
  const ordered: string[] = [];
  let guard = ids.length + 2;
  while (remaining.size) {
    guard -= 1;
    if (guard < 0) return { ok: false, error: SHELL_FLOW_CYCLE };
    const starts = [...remaining].filter((id) => (incoming.get(id) ?? []).every((src) => !remaining.has(src)));
    if (!starts.length) return { ok: false, error: SHELL_FLOW_CYCLE };
    let best: string[] | null = null;
    for (const start of starts) {
      const path = longestPath(start, remaining, outgoing, byId);
      if (!path.length) return { ok: false, error: SHELL_FLOW_CYCLE };
      if (!best || pathBetter(path, best, byId)) best = path;
    }
    if (!best?.length) return { ok: false, error: SHELL_FLOW_CYCLE };
    for (const id of best) {
      if (!remaining.has(id)) continue;
      ordered.push(id);
      remaining.delete(id);
    }
  }
  return { ok: true, ids: [...ordered, ...islandIds] };
}

export function planSectionOrder(input: {
  sections: readonly { id: number; sortOrder: number }[];
  shells: readonly { id: number; sectionId: number | null; sortOrder: number }[];
  links: readonly { fromId: number; toId: number }[];
}): { ok: true; updates: { id: number; sortOrder: number }[] } | { ok: false; error: string } {
  const shells = input.shells.filter((shell) => shell.sectionId != null);
  if (!shells.length) return { ok: true, updates: [] };
  const ordered = orderShellsByFlow(
    shells.map((shell) => ({ id: String(shell.id), sortOrder: shell.sortOrder })),
    input.links.map((link) => ({ fromId: String(link.fromId), toId: String(link.toId) })),
  );
  if (!ordered.ok) return ordered;
  const sectionOf = new Map(shells.map((shell) => [String(shell.id), shell.sectionId as number]));
  const seen = new Set<number>();
  const sequence: number[] = [];
  for (const id of ordered.ids) {
    const sectionId = sectionOf.get(id);
    if (sectionId == null || seen.has(sectionId)) continue;
    seen.add(sectionId);
    sequence.push(sectionId);
  }
  const rest = [...input.sections]
    .filter((section) => !seen.has(section.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  for (const section of rest) sequence.push(section.id);
  const current = [...input.sections].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((section) => section.id);
  const same =
    sequence.length === current.length && sequence.every((id, index) => id === current[index]);
  if (same) return { ok: true, updates: [] };
  return {
    ok: true,
    updates: sequence.map((id, sortOrder) => ({ id, sortOrder })),
  };
}

export function isStandaloneLabor(item: LaborHint, laborNames: readonly string[] = []): boolean {
  if (item.laborRate) return true;
  const partNumber = (item.partNumber ?? "").trim().toLowerCase();
  const description = (item.description ?? "").trim().toLowerCase();
  for (const name of laborNames) {
    const needle = name.trim().toLowerCase();
    if (!needle) continue;
    if (partNumber === needle || description === needle) return true;
  }
  const partSection = (item.partSection ?? "").trim().toLowerCase();
  const partType = (item.partType ?? "").trim().toLowerCase();
  if (partSection === "labor" || partSection === "labour") return true;
  if (partType === "labor" || partType === "labour") return true;
  const priceList = (item.priceList ?? "").trim().toLowerCase();
  if (priceList === "labor" || priceList === "labour" || priceList.includes("labor rate")) return true;
  const unit = (item.unit ?? "").trim().toLowerCase();
  if (!hourUnit(unit)) return false;
  const section = (item.section ?? "").trim().toLowerCase();
  if (/^labou?r\b/.test(section)) return true;
  return namedLaborKey(`${item.description ?? ""} ${item.partNumber ?? ""}`) != null;
}

export function laborKeyForStandalone(item: LaborHint): { key: string; label: string } {
  const named = namedLaborKey(`${item.description ?? ""} ${item.partNumber ?? ""}`);
  if (named) return { key: named, label: HOUR_LABEL[named] ?? named };
  const label = (item.description ?? "").trim() || (item.partNumber ?? "").trim() || "Labor";
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "labor";
  return { key, label };
}

export function extractMuscles(items: readonly MuscleSourceItem[], laborNames: readonly string[] = []): {
  interiorIds: number[];
  muscles: MuscleDraft[];
} {
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const groups = new Map<string, MuscleDraft>();
  const interiorIds: number[] = [];
  for (const item of ordered) {
    if (isStandaloneLabor(item, laborNames)) {
      const named = laborKeyForStandalone(item);
      const qty = positiveQty(item.qty);
      pushEntry(groups, named.key, named.label, {
        itemId: item.id,
        source: "standalone",
        hours: roundHours(qty),
        qty,
        label: itemLabel(item),
        laborKey: named.key,
      });
      continue;
    }
    interiorIds.push(item.id);
    for (const column of LINE_HOUR_COLUMNS) {
      const per = Number(item.hours[column.key]) || 0;
      if (!(per > 0)) continue;
      const key = HOUR_KEY_BY_LINE[column.key];
      const qty = positiveQty(item.qty);
      pushEntry(groups, key, HOUR_LABEL[key] ?? column.header, {
        itemId: item.id,
        source: "bucket",
        hours: roundHours(qty * per),
        qty,
        label: itemLabel(item),
        laborKey: key,
      });
    }
  }
  const muscles = [...groups.values()].sort((a, b) => laborRank(a.laborKey) - laborRank(b.laborKey) || a.label.localeCompare(b.label));
  return { interiorIds, muscles };
}

export function conveyorTotals(
  items: readonly MuscleSourceItem[],
  shellType: string,
  laborNames: readonly string[] = [],
): { hours: { key: string; label: string; hours: number }[]; ac: number | null; dc: number | null; materialCost: number } {
  const extracted = extractMuscles(items, laborNames);
  const interior = new Set(extracted.interiorIds);
  let materialCost = 0;
  let ac = 0;
  let dc = 0;
  for (const item of items) {
    if (!interior.has(item.id)) continue;
    materialCost = roundMoney(materialCost + positiveQty(item.qty) * (Number(item.unitCost) || 0));
    const amps = Number(item.loadAmps);
    if (!Number.isFinite(amps) || amps < 0) continue;
    if (item.loadType === "DC") dc = roundAmps(dc + amps);
    else ac = roundAmps(ac + amps);
  }
  const power = shellType.trim().toLowerCase() === "conveyor";
  return {
    hours: extracted.muscles.map((muscle) => ({ key: muscle.laborKey, label: muscle.label, hours: muscle.totalHours })),
    ac: power ? ac : null,
    dc: power ? dc : null,
    materialCost,
  };
}

export function zonePowerRollup(
  shells: readonly { shellType: string; ac: number | null; dc: number | null }[],
): { ac: number | null; dc: number | null } {
  let ac = 0;
  let dc = 0;
  let any = false;
  for (const shell of shells) {
    if (shell.ac == null && shell.dc == null) continue;
    any = true;
    ac = roundAmps(ac + (shell.ac ?? 0));
    dc = roundAmps(dc + (shell.dc ?? 0));
  }
  return any ? { ac, dc } : { ac: null, dc: null };
}

export function parseComplementPct(raw: unknown): { ok: true; pct: number } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) return { ok: false, error: "Complement is a whole percent from 1 to 99." };
  const pct = Number(text);
  if (!Number.isInteger(pct) || pct <= 0 || pct >= 100) {
    return { ok: false, error: "Complement is a whole percent from 1 to 99." };
  }
  return { ok: true, pct };
}

export function cleanShellAttributes(list: readonly ShellAttribute[] | null | undefined): ShellAttribute[] {
  const out: ShellAttribute[] = [];
  for (const row of list ?? []) {
    if (out.length >= SHELL_ATTR_LIMIT) break;
    const key = cleanText(row?.key, 80);
    const value = cleanText(row?.value, 80);
    if (!key && !value) continue;
    out.push({ key, value });
  }
  return out;
}

export function cleanShellType(raw: unknown): string {
  const text = cleanText(raw, 40).toLowerCase();
  return text || "conveyor";
}

export function builderSqlWritesCatalog(sql: string): boolean {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");
  const matcher =
    /\b(?:insert\s+into|update|delete\s+from)\s+([a-z_][a-z0-9_]*)/gi;
  let hit: RegExpExecArray | null;
  while ((hit = matcher.exec(text))) {
    if (CATALOG_TABLE.test(hit[1] ?? "")) return true;
  }
  return false;
}

export function assertEstimateLocalWrite(sql: string): void {
  if (builderSqlWritesCatalog(sql)) {
    const error = new Error(CATALOG_WRITE_MESSAGE);
    error.name = "BuilderRuleError";
    throw error;
  }
}

export function localLaborColumn(laborKey: string, source: "bucket" | "standalone"): string | null {
  if (source === "standalone") return "qty";
  return HOUR_SQL[laborKey] ?? null;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export type DragPeer = { id: string; parentId: string; x: number; y: number };
export type DragLink = { id: string; fromId: string; toId: string };

export function brokenLinkIds(
  links: readonly DragLink[],
  start: ReadonlyMap<string, Point>,
  next: ReadonlyMap<string, Point>,
  detach = FLOW_DETACH_DISTANCE,
): string[] {
  const unlinkIds: string[] = [];
  for (const link of links) {
    const a0 = start.get(link.fromId);
    const b0 = start.get(link.toId);
    const a1 = next.get(link.fromId);
    const b1 = next.get(link.toId);
    if (!a0 || !b0 || !a1 || !b1) continue;
    if (distance(a1, b1) > distance(a0, b0) + detach - 1e-6) unlinkIds.push(link.id);
  }
  return unlinkIds;
}

export function flowLinksAfterDrag(input: {
  kind: "shell" | "system";
  id: string;
  parentId: string;
  from: Point;
  to: Point;
  peers: readonly DragPeer[];
  links: readonly DragLink[];
  detach?: number;
  snap?: number;
}): { unlinkIds: string[]; linkTo: string | null; linkFrom: string | null; hint: string } {
  const detach = input.detach ?? FLOW_DETACH_DISTANCE;
  const snap = input.snap ?? FLOW_SNAP_DISTANCE;
  const start = new Map<string, Point>();
  const next = new Map<string, Point>();
  for (const peer of input.peers) {
    start.set(peer.id, { x: peer.x, y: peer.y });
    next.set(peer.id, { x: peer.x, y: peer.y });
  }
  start.set(input.id, input.from);
  next.set(input.id, input.to);
  const unlinkIds = brokenLinkIds(input.links, start, next, detach);
  const near = input.peers
    .filter((peer) => peer.id !== input.id)
    .map((peer) => ({ peer, distance: distance(input.to, peer) }))
    .filter((row) => row.distance <= snap)
    .sort((a, b) => a.distance - b.distance || a.peer.id.localeCompare(b.peer.id));
  const closest = near[0]?.peer ?? null;
  if (!closest) return { unlinkIds, linkTo: null, linkFrom: null, hint: "" };
  if (closest.parentId !== input.parentId) {
    return {
      unlinkIds,
      linkTo: null,
      linkFrom: null,
      hint: input.kind === "shell" ? SHELL_PARENT_HINT : SYSTEM_PARENT_HINT,
    };
  }
  const already = input.links.some(
    (link) =>
      !unlinkIds.includes(link.id) &&
      ((link.fromId === input.id && link.toId === closest.id) || (link.fromId === closest.id && link.toId === input.id)),
  );
  if (already) return { unlinkIds, linkTo: null, linkFrom: null, hint: "" };
  const leftFirst = input.to.x < closest.x || (input.to.x === closest.x && input.to.y <= closest.y);
  return {
    unlinkIds,
    linkFrom: leftFirst ? input.id : closest.id,
    linkTo: leftFirst ? closest.id : input.id,
    hint: "",
  };
}

export type HierarchyItem = MuscleSourceItem & {
  powerZone: string;
  /** Cost-tab or belongs-to text. Used only when the line has no section id. */
  sectionName: string;
  /** estimate_sections.id on the line. This is the same association the estimate uses. */
  sectionId?: number | null;
};

/**
 * The shell for one estimate line. The section id wins, the same way By section
 * does. A cost-tab label such as Material matches a shell only when a section
 * is actually named that. Anything else is Unsectioned.
 */
export function shellForEstimateLine(
  input: { estimateSectionId?: number | null; sectionText?: string | null },
  sections: readonly { id: number; name: string; sortOrder: number }[],
): { sectionId: number | null; name: string; sortOrder: number } {
  const list = [...sections].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const id = input.estimateSectionId ?? null;
  if (id != null) {
    const byId = list.find((section) => section.id === id);
    if (byId) return { sectionId: byId.id, name: byId.name.trim() || "Section", sortOrder: byId.sortOrder };
  }
  const key = sectionNameKey(input.sectionText ?? "");
  if (key) {
    const byName = list.find((section) => sectionNameKey(section.name) === key);
    if (byName) return { sectionId: byName.id, name: byName.name.trim() || "Section", sortOrder: byName.sortOrder };
  }
  return { sectionId: null, name: UNSECTIONED_SHELL_NAME, sortOrder: 1_000_000 };
}

/** The shell tile under a canvas point, if the drop landed on one. */
export function shellUnderPoint(
  frames: readonly { kind: string; refId: number; x: number; y: number; w: number; h: number }[],
  x: number,
  y: number,
): number | null {
  const hits = frames.filter(
    (frame) => frame.kind === "shell" && x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h,
  );
  return hits.at(-1)?.refId ?? null;
}
export type HierarchySection = { id: number; name: string; sortOrder: number };

export type HierarchyPlan = {
  area: { name: string; x: number; y: number; w: number; h: number };
  system: { name: string; x: number; y: number; w: number; h: number };
  zones: { key: string; name: string; x: number; y: number; w: number; h: number }[];
  shells: {
    key: string;
    name: string;
    sectionId: number | null;
    zoneKey: string;
    shellType: string;
    x: number;
    y: number;
    w: number;
    h: number;
    sortOrder: number;
  }[];
  items: { id: number; shellKey: string; x: number; y: number; interior: boolean }[];
  muscles: { shellKey: string; laborKey: string; label: string; x: number; y: number; entries: MuscleEntry[] }[];
  chains: { fromId: number; toId: number }[];
  flow: { fromKey: string; toKey: string }[];
};

export function planLoadedHierarchy(input: {
  sections: readonly HierarchySection[];
  items: readonly HierarchyItem[];
  laborNames?: readonly string[];
}): HierarchyPlan {
  const laborNames = input.laborNames ?? [];
  const shellOrder: { key: string; name: string; sectionId: number | null; sortOrder: number; items: HierarchyItem[] }[] = [];
  const shellIndex = new Map<string, (typeof shellOrder)[number]>();
  const sections = [...input.sections].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const loose = [...input.items].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  for (const item of loose) {
    const resolved = shellForEstimateLine({ estimateSectionId: item.sectionId, sectionText: item.sectionName }, sections);
    const key = resolved.sectionId != null ? `id:${resolved.sectionId}` : sectionNameKey(resolved.name) || "unsectioned";
    let shell = shellIndex.get(key);
    if (!shell) {
      shell = { key, name: resolved.name, sectionId: resolved.sectionId, sortOrder: resolved.sortOrder, items: [] };
      shellIndex.set(key, shell);
      shellOrder.push(shell);
    }
    shell.items.push(item);
  }
  shellOrder.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

  const zoneOrder: { key: string; name: string; shells: typeof shellOrder }[] = [];
  const zoneIndex = new Map<string, (typeof zoneOrder)[number]>();
  for (const shell of shellOrder) {
    const zoneName = zoneNameFor(shell.items.map((item) => item.powerZone));
    const zoneKey = sectionNameKey(zoneName) || "zone-1";
    let zone = zoneIndex.get(zoneKey);
    if (!zone) {
      zone = { key: zoneKey, name: zoneName, shells: [] };
      zoneIndex.set(zoneKey, zone);
      zoneOrder.push(zone);
    }
    zone.shells.push(shell);
  }
  zoneOrder.sort((a, b) => {
    const aSort = Math.min(...a.shells.map((shell) => shell.sortOrder));
    const bSort = Math.min(...b.shells.map((shell) => shell.sortOrder));
    return aSort - bSort || a.name.localeCompare(b.name);
  });

  const shells: HierarchyPlan["shells"] = [];
  const placedItems: HierarchyPlan["items"] = [];
  const muscles: HierarchyPlan["muscles"] = [];
  const chains: HierarchyPlan["chains"] = [];
  const zones: HierarchyPlan["zones"] = [];
  let zoneY = FRAME_ORIGIN + FRAME_HEAD + FRAME_PAD + FRAME_HEAD + FRAME_PAD;
  let maxRight = FRAME_ORIGIN + 280;
  for (const zone of zoneOrder) {
    let shellX = FRAME_ORIGIN + FRAME_PAD * 3;
    const shellY = zoneY + FRAME_HEAD + FRAME_PAD;
    let rowH = 80;
    const zoneShells: HierarchyPlan["shells"] = [];
    for (const shell of zone.shells) {
      const extracted = extractMuscles(shell.items, laborNames);
      const interior = shell.items
        .filter((item) => extracted.interiorIds.includes(item.id))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
      const muscleCount = Math.max(extracted.muscles.length, 1);
      const rowCount = Math.max(interior.length, 1);
      const innerH = Math.max(SHELL_ITEM_H, muscleCount * SHELL_MUSCLE_H + Math.max(0, muscleCount - 1) * MUSCLE_GAP);
      const width = FRAME_PAD + rowCount * SHELL_ITEM_W + Math.max(0, rowCount - 1) * ITEM_GAP + 18 + SHELL_MUSCLE_W + FRAME_PAD;
      const height = FRAME_HEAD + FRAME_PAD + innerH + FRAME_PAD;
      const placed = {
        key: shell.key,
        name: shell.name,
        sectionId: shell.sectionId,
        zoneKey: zone.key,
        shellType: "conveyor",
        x: shellX,
        y: shellY,
        w: width,
        h: height,
        sortOrder: shell.sortOrder,
      };
      zoneShells.push(placed);
      shells.push(placed);
      interior.forEach((item, index) => {
        placedItems.push({
          id: item.id,
          shellKey: shell.key,
          x: shellX + FRAME_PAD + index * (SHELL_ITEM_W + ITEM_GAP),
          y: shellY + FRAME_HEAD + FRAME_PAD,
          interior: true,
        });
      });
      for (let index = 0; index < interior.length - 1; index += 1) {
        const from = interior[index];
        const to = interior[index + 1];
        if (from && to) chains.push({ fromId: from.id, toId: to.id });
      }
      extracted.muscles.forEach((muscle, index) => {
        muscles.push({
          shellKey: shell.key,
          laborKey: muscle.laborKey,
          label: muscle.label,
          x: shellX + width - FRAME_PAD - SHELL_MUSCLE_W,
          y: shellY + FRAME_HEAD + FRAME_PAD + index * (SHELL_MUSCLE_H + MUSCLE_GAP),
          entries: muscle.entries,
        });
      });
      const standalone = new Set(
        extracted.muscles.flatMap((muscle) => muscle.entries.filter((entry) => entry.source === "standalone").map((entry) => entry.itemId)),
      );
      for (const item of shell.items) {
        if (!standalone.has(item.id)) continue;
        if (placedItems.some((row) => row.id === item.id)) continue;
        const muscle = [...muscles].reverse().find((row) => row.shellKey === shell.key && row.entries.some((entry) => entry.itemId === item.id));
        placedItems.push({
          id: item.id,
          shellKey: shell.key,
          x: muscle?.x ?? shellX + width - FRAME_PAD - SHELL_MUSCLE_W,
          y: muscle?.y ?? shellY + FRAME_HEAD + FRAME_PAD,
          interior: false,
        });
      }
      shellX += width + SHELL_GAP;
      rowH = Math.max(rowH, height);
    }
    const zoneX = FRAME_ORIGIN + FRAME_PAD * 2;
    const zoneW = Math.max(240, shellX - zoneX);
    const zoneH = FRAME_HEAD + FRAME_PAD + rowH + FRAME_PAD;
    zones.push({ key: zone.key, name: zone.name, x: zoneX, y: zoneY, w: zoneW, h: zoneH });
    maxRight = Math.max(maxRight, zoneX + zoneW);
    zoneY += zoneH + ZONE_GAP;
  }
  if (!zones.length) {
    zones.push({
      key: "zone-1",
      name: "Zone 1",
      x: FRAME_ORIGIN + FRAME_PAD * 2,
      y: FRAME_ORIGIN + FRAME_HEAD + FRAME_PAD + FRAME_HEAD + FRAME_PAD,
      w: 280,
      h: 120,
    });
    zoneY = zones[0]!.y + zones[0]!.h + ZONE_GAP;
  }
  const system = {
    name: "System 1",
    x: FRAME_ORIGIN + FRAME_PAD,
    y: FRAME_ORIGIN + FRAME_HEAD + FRAME_PAD,
    w: Math.max(320, maxRight - (FRAME_ORIGIN + FRAME_PAD) + FRAME_PAD),
    h: Math.max(160, zoneY - (FRAME_ORIGIN + FRAME_HEAD + FRAME_PAD)),
  };
  const area = {
    name: "Area 1",
    x: FRAME_ORIGIN,
    y: FRAME_ORIGIN,
    w: system.w + FRAME_PAD * 2,
    h: system.h + FRAME_HEAD + FRAME_PAD * 2,
  };
  const flow: HierarchyPlan["flow"] = [];
  const series = [...shells].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  for (let index = 0; index < series.length - 1; index += 1) {
    const from = series[index];
    const to = series[index + 1];
    if (from && to) flow.push({ fromKey: from.key, toKey: to.key });
  }
  return { area, system, zones, shells, items: placedItems, muscles, chains, flow };
}

export function zoneNameFor(powerZones: readonly string[]): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of powerZones) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names.length === 1 ? names[0]! : "Zone 1";
}

function pushEntry(groups: Map<string, MuscleDraft>, key: string, label: string, entry: MuscleEntry) {
  let muscle = groups.get(key);
  if (!muscle) {
    muscle = { laborKey: key, label, entries: [], totalHours: 0 };
    groups.set(key, muscle);
  }
  if (muscle.entries.some((row) => row.itemId === entry.itemId && row.source === entry.source)) return;
  muscle.entries.push(entry);
  muscle.totalHours = roundHours(muscle.totalHours + entry.hours);
}

function namedLaborKey(text: string): string | null {
  for (const row of NAMED_LABOR) {
    if (row.re.test(text)) return row.key;
  }
  return null;
}

function hourUnit(unit: string): boolean {
  return unit === "hr" || unit === "hrs" || unit === "hour" || unit === "hours";
}

function laborRank(key: string): number {
  const index = HOUR_ORDER.indexOf(key);
  return index < 0 ? HOUR_ORDER.length + 1 : index;
}

function itemLabel(item: MuscleSourceItem): string {
  return item.partNumber.trim() || item.description.trim() || "Item";
}

function positiveQty(qty: number): number {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return n;
}

function longestPath(
  start: string,
  remaining: ReadonlySet<string>,
  outgoing: ReadonlyMap<string, string[]>,
  byId: ReadonlyMap<string, FlowNode>,
): string[] {
  const memo = new Map<string, string[]>();
  const trail = new Set<string>();
  function walk(id: string): string[] {
    const cached = memo.get(id);
    if (cached) return cached;
    if (trail.has(id)) return [];
    trail.add(id);
    let best = [id];
    for (const next of outgoing.get(id) ?? []) {
      if (!remaining.has(next) || trail.has(next)) continue;
      const sub = walk(next);
      if (!sub.length) continue;
      const candidate = [id, ...sub];
      if (pathBetter(candidate, best, byId)) best = candidate;
    }
    trail.delete(id);
    memo.set(id, best);
    return best;
  }
  return walk(start);
}

function pathBetter(a: readonly string[], b: readonly string[], byId: ReadonlyMap<string, FlowNode>): boolean {
  if (a.length !== b.length) return a.length > b.length;
  return cmpSeq(a, b, byId) < 0;
}

function cmpSeq(a: readonly string[], b: readonly string[], byId: ReadonlyMap<string, FlowNode>): number {
  const count = Math.min(a.length, b.length);
  for (let index = 0; index < count; index += 1) {
    const left = byId.get(a[index] ?? "");
    const right = byId.get(b[index] ?? "");
    if (!left || !right) continue;
    const cmp = cmpNode(left, right);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

function cmpNode(a: FlowNode, b: FlowNode): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function hasCycle(ids: readonly string[], outgoing: ReadonlyMap<string, string[]>): boolean {
  const color = new Map<string, number>();
  function visit(id: string): boolean {
    const state = color.get(id) ?? 0;
    if (state === 1) return true;
    if (state === 2) return false;
    color.set(id, 1);
    for (const next of outgoing.get(id) ?? []) {
      if (visit(next)) return true;
    }
    color.set(id, 2);
    return false;
  }
  return ids.some((id) => visit(id));
}

function finiteSort(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function cleanText(raw: unknown, max: number): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function roundMoney(n: number): number {
  return Math.round((n + 1e-9) * 100) / 100;
}

function roundAmps(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function emptyHours(): LineHours {
  return emptyLineHours();
}

/** Two decimals, including trailing zeros, so hour sums do not show binary junk. */
export function formatBuilderHours(n: number): string {
  return roundHours(Number(n) || 0).toFixed(2);
}

/** Up to two decimals. Trailing zeros drop. 12.5000000001 displays as 12.5. */
export function formatBuilderAmps(n: number): string {
  const rounded = roundBuilderNumber(Number(n) || 0);
  return rounded.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

/** Quantity for a labor row. Four decimals, trailing zeros drop. */
export function formatBuilderQty(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round((n + 1e-9) * 10000) / 10000;
  return String(rounded);
}

export function laborTypeLabel(key: string): string {
  return HOUR_LABEL[key] ?? key.replace(/_/g, " ").toUpperCase();
}

export type ShellLaborEntry = {
  laborKey: string;
  label: string;
  source: "bucket" | "standalone";
  hours: number;
};

export type ShellWorkingLine = {
  itemId: number | null;
  /** Catalog part or assembly id. Display roll-up only. Save ignores it. */
  catalogId?: number | null;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  kind: "part" | "labor";
  labor: ShellLaborEntry[];
};

export type ShellLaborGroupLine = {
  itemId: number | null;
  catalogId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  hours: number;
  source: "bucket" | "standalone";
  laborKey: string;
  kind: "part" | "labor";
};

export type LaborRollupMember = {
  catalogId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  hours: number;
  kind: "part" | "labor";
};

export type LaborRollup<T extends LaborRollupMember = LaborRollupMember> = {
  key: string;
  catalogId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  hours: number;
  count: number;
  kind: "part" | "labor";
  members: T[];
};

export type ShellLaborGroup = {
  laborKey: string;
  label: string;
  totalHours: number;
  /** One entry per source line. Totals are the sum of these hours. */
  lines: ShellLaborGroupLine[];
  /** Same lines, merged for display. Hours and qty are sums. */
  rows: LaborRollup<ShellLaborGroupLine>[];
};

/**
 * Tiles in series order inside each zone. Stored shell coordinates are ignored
 * so an old frame that grew around its parts cannot overlap the next shell.
 */
export function packShellTiles(input: {
  zones: readonly { id: number; x: number; y: number }[];
  shells: readonly { id: number; zoneId: number; sortOrder: number }[];
  links: readonly { fromId: number; toId: number }[];
}): Map<number, { x: number; y: number }> {
  const positions = new Map<number, { x: number; y: number }>();
  const zoneById = new Map(input.zones.map((zone) => [zone.id, zone]));
  const byZone = new Map<number, { id: number; zoneId: number; sortOrder: number }[]>();
  for (const shell of input.shells) {
    const list = byZone.get(shell.zoneId) ?? [];
    list.push(shell);
    byZone.set(shell.zoneId, list);
  }
  for (const [zoneId, shells] of byZone) {
    const zone = zoneById.get(zoneId);
    const originX = (zone?.x ?? 0) + FRAME_PAD;
    const originY = (zone?.y ?? 0) + FRAME_HEAD + FRAME_PAD;
    const ids = new Set(shells.map((shell) => shell.id));
    const ordered = orderShellsByFlow(
      shells.map((shell) => ({ id: String(shell.id), sortOrder: finiteSort(shell.sortOrder) })),
      input.links
        .filter((link) => ids.has(link.fromId) && ids.has(link.toId) && link.fromId !== link.toId)
        .map((link) => ({ fromId: String(link.fromId), toId: String(link.toId) })),
    );
    const sequence = ordered.ok ? ordered.ids : [...shells].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((shell) => String(shell.id));
    sequence.forEach((id, index) => {
      positions.set(Number(id), {
        x: originX + index * (SHELL_TILE_W + SHELL_GAP),
        y: originY,
      });
    });
  }
  return positions;
}

export function shellTileFacts(input: {
  shellType: string;
  items: readonly { id: number; qty: number; unitCost: number; loadAmps: number; loadType: "AC" | "DC" }[];
  muscles: readonly {
    laborKey: string;
    label: string;
    entries: readonly { itemId: number; source: "bucket" | "standalone"; hours: number }[];
  }[];
}): {
  hours: { key: string; label: string; hours: number }[];
  ac: number | null;
  dc: number | null;
  materialCost: number;
} {
  const standalone = standaloneItemIds(input.muscles);
  let materialCost = 0;
  let ac = 0;
  let dc = 0;
  for (const item of input.items) {
    if (standalone.has(item.id)) continue;
    materialCost = roundMoney(materialCost + positiveQty(item.qty) * (Number(item.unitCost) || 0));
    const amps = Number(item.loadAmps);
    if (!Number.isFinite(amps) || amps < 0) continue;
    if (item.loadType === "DC") dc = roundBuilderNumber(dc + amps);
    else ac = roundBuilderNumber(ac + amps);
  }
  const hours = input.muscles
    .map((muscle) => ({
      key: muscle.laborKey,
      label: muscle.label || laborTypeLabel(muscle.laborKey),
      hours: roundHours(muscle.entries.reduce((sum, entry) => sum + (Number(entry.hours) || 0), 0)),
    }))
    .filter((row) => row.hours > 0)
    .sort((a, b) => b.hours - a.hours || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
  const power = input.shellType.trim().toLowerCase() === "conveyor";
  return { hours, ac: power ? ac : null, dc: power ? dc : null, materialCost };
}

export function shellWorkingLines(
  shellId: number,
  items: readonly {
    id: number;
    shellId: number | null;
    partId?: number | null;
    partNumber: string;
    name: string;
    qty: number;
    unit: string;
    unitCost: number;
  }[],
  muscles: readonly {
    shellId: number;
    laborKey: string;
    label: string;
    entries: readonly { itemId: number; source: "bucket" | "standalone"; hours: number; label: string }[];
  }[],
): ShellWorkingLine[] {
  const shellMuscles = muscles.filter((muscle) => muscle.shellId === shellId);
  const standalone = standaloneItemIds(shellMuscles);
  return items
    .filter((item) => item.shellId === shellId)
    .map((item) => {
      const labor = shellMuscles.flatMap((muscle) =>
        muscle.entries
          .filter((entry) => entry.itemId === item.id)
          .filter((entry) => (standalone.has(item.id) ? entry.source === "standalone" : entry.source === "bucket"))
          .map((entry) => ({
            laborKey: muscle.laborKey,
            label: muscle.label || laborTypeLabel(muscle.laborKey),
            source: entry.source,
            hours: roundHours(entry.hours),
          })),
      );
      return {
        itemId: item.id,
        catalogId: catalogIdOf(item.partId),
        partNumber: item.partNumber,
        description: item.name,
        qty: Number(item.qty) || 0,
        unit: item.unit,
        unitCost: Number(item.unitCost) || 0,
        kind: standalone.has(item.id) ? ("labor" as const) : ("part" as const),
        labor,
      };
    });
}

/** Part or assembly id when it is a positive integer. Otherwise no catalog identity. */
export function catalogIdOf(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

/**
 * Identity for a labor-list row. Catalog id wins. Without one, the code and
 * description match after trimming and ignoring case. Kind stays in the key
 * so a part line does not merge with a standalone labor line.
 */
export function laborRollupKey(member: Pick<LaborRollupMember, "catalogId" | "partNumber" | "description" | "kind">): string {
  const kind = member.kind === "labor" ? "labor" : "part";
  const id = catalogIdOf(member.catalogId);
  if (id != null) return `${kind}:id:${id}`;
  const code = member.partNumber.replace(/\s+/g, " ").trim().toLowerCase();
  const description = member.description.replace(/\s+/g, " ").trim().toLowerCase();
  return `${kind}:text:${code}\u0000${description}`;
}

/** Sum of cent-rounded hours. Subsets add back to the same total. */
export function sumBuilderHours(values: readonly number[]): number {
  const cents = values.reduce((sum, value) => sum + Math.round((Number(value) || 0) * 100), 0);
  return cents / 100;
}

function sumBuilderQty(values: readonly number[]): number {
  const units = values.reduce((sum, value) => sum + Math.round((Number(value) || 0) * 10000), 0);
  return units / 10000;
}

/**
 * Merges labor-list rows that are the same item. Display only: members stay
 * intact, and hours are the sum of the member hours.
 */
export function rollUpLaborLines<T extends LaborRollupMember>(
  lines: readonly T[],
  options?: { order?: "hours" | "saved" },
): LaborRollup<T>[] {
  const out: LaborRollup<T>[] = [];
  const index = new Map<string, LaborRollup<T>>();
  for (const line of lines) {
    const key = laborRollupKey(line);
    let row = index.get(key);
    if (!row) {
      row = {
        key,
        catalogId: catalogIdOf(line.catalogId),
        partNumber: line.partNumber,
        description: line.description,
        qty: 0,
        hours: 0,
        count: 0,
        kind: line.kind === "labor" ? "labor" : "part",
        members: [],
      };
      index.set(key, row);
      out.push(row);
    }
    row.members.push(line);
    row.count += 1;
  }
  for (const row of out) {
    row.qty = sumBuilderQty(row.members.map((member) => member.qty));
    row.hours = sumBuilderHours(row.members.map((member) => member.hours));
  }
  if (options?.order !== "saved") {
    out.sort((a, b) => b.hours - a.hours || a.description.localeCompare(b.description) || a.partNumber.localeCompare(b.partNumber));
  }
  return out;
}

export type MuscleLaborSource = {
  id: number;
  itemId: number;
  source: "bucket" | "standalone";
  hours: number;
  qty: number;
  label: string;
};

export type MuscleLaborItem = {
  id: number;
  partId: number | null;
  partNumber: string;
  name: string;
};

export type MuscleLaborMember = LaborRollupMember & {
  id: number;
  itemId: number;
  source: "bucket" | "standalone";
  label: string;
};

/** Muscle box rows. Same merge as a shell labor group. Does not write hours. */
export function rollUpMuscleEntries(
  entries: readonly MuscleLaborSource[],
  items: readonly MuscleLaborItem[],
): LaborRollup<MuscleLaborMember>[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const sorted = [...entries].sort(
    (a, b) => (Number(b.hours) || 0) - (Number(a.hours) || 0) || a.label.localeCompare(b.label) || a.id - b.id,
  );
  return rollUpLaborLines(
    sorted.map((entry) => {
      const item = byId.get(entry.itemId);
      const partNumber = item?.partNumber ?? "";
      const named = (item?.name ?? "").replace(/\s+/g, " ").trim();
      return {
        id: entry.id,
        itemId: entry.itemId,
        source: entry.source,
        label: entry.label,
        catalogId: catalogIdOf(item?.partId),
        partNumber,
        description: named || entry.label,
        qty: Number(entry.qty) || 0,
        hours: roundHours(entry.hours),
        kind: entry.source === "standalone" ? ("labor" as const) : ("part" as const),
      };
    }),
  );
}

/**
 * Groups by labor type, highest total hours first. Display rows merge duplicate items.
 * Line order inside a group follows hours unless the caller asks for the saved order.
 * Either way the group total is the sum of the member hours.
 */
export function groupShellLabor(
  lines: readonly ShellWorkingLine[],
  options?: { lineOrder?: "hours" | "saved" },
): ShellLaborGroup[] {
  const groups = new Map<string, ShellLaborGroup>();
  for (const line of lines) {
    for (const entry of line.labor) {
      const hours = roundHours(entry.hours);
      if (entry.source === "bucket" && !(hours > 0)) continue;
      const key = entry.laborKey;
      let group = groups.get(key);
      if (!group) {
        group = { laborKey: key, label: entry.label || laborTypeLabel(key), totalHours: 0, lines: [], rows: [] };
        groups.set(key, group);
      }
      group.lines.push({
        itemId: line.itemId,
        catalogId: catalogIdOf(line.catalogId),
        partNumber: line.partNumber,
        description: line.description,
        qty: Number(line.qty) || 0,
        hours,
        source: entry.source,
        laborKey: key,
        kind: line.kind === "labor" ? "labor" : "part",
      });
    }
  }
  const ordered = [...groups.values()];
  const savedOrder = options?.lineOrder === "saved";
  for (const group of ordered) {
    if (!savedOrder) {
      group.lines.sort((a, b) => b.hours - a.hours || a.description.localeCompare(b.description) || a.partNumber.localeCompare(b.partNumber));
    }
    group.rows = rollUpLaborLines(group.lines, savedOrder ? { order: "saved" } : undefined);
    group.totalHours = sumBuilderHours(group.lines.map((line) => line.hours));
  }
  ordered.sort((a, b) => b.totalHours - a.totalHours || a.label.localeCompare(b.label) || a.laborKey.localeCompare(b.laborKey));
  return ordered;
}

/**
 * A part just added with Add line, shown in this shell's labor list.
 * Stored estimate hours are per unit. The shell list shows quantity times
 * those hours, the same way a loaded line's muscle row does.
 */
export function shellLaborFromAddedPart(input: {
  catalogId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  hours: LineHours;
}): ShellWorkingLine {
  const qty = Number(input.qty) || 0;
  const labor: ShellLaborEntry[] = [];
  for (const column of LINE_HOUR_COLUMNS) {
    const per = roundHours(input.hours[column.key] ?? 0);
    if (!(per > 0)) continue;
    const key = HOUR_KEY_BY_LINE[column.key];
    labor.push({
      laborKey: key,
      label: laborTypeLabel(key),
      source: "bucket",
      hours: roundHours(qty * per),
    });
  }
  return {
    itemId: null,
    catalogId: catalogIdOf(input.catalogId),
    partNumber: input.partNumber,
    description: input.description,
    qty,
    unit: input.unit || "ea",
    unitCost: Number(input.unitCost) || 0,
    kind: "part",
    labor,
  };
}

export function prepareShellCopy(
  lines: readonly ShellWorkingLine[],
): { ok: true; lines: ShellWorkingLine[] } | { ok: false; error: string } {
  if (lines.length > 400) return { ok: false, error: "A shell can hold 400 lines." };
  const out: ShellWorkingLine[] = [];
  for (const line of lines) {
    const description = cleanText(line.description, 200);
    const partNumber = cleanText(line.partNumber, 80);
    const unit = cleanText(line.unit, 20) || "ea";
    const qty = Number(line.qty);
    if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: "Quantity stays above zero." };
    const unitCost = Number(line.unitCost);
    if (!Number.isFinite(unitCost) || unitCost < 0) return { ok: false, error: "Cost stays at zero or more." };
    const labor: ShellLaborEntry[] = [];
    if (line.kind === "labor") {
      const entry = line.labor[0];
      const key = cleanLaborKey(entry?.laborKey ?? "");
      if (!key) return { ok: false, error: "Name the labor type." };
      const hours = roundHours(entry?.hours ?? 0);
      if (!(hours > 0)) return { ok: false, error: "Enter hours for each labor line, or remove it." };
      labor.push({ laborKey: key, label: laborTypeLabel(key), source: "standalone", hours });
    } else {
      const seen = new Set<string>();
      for (const entry of line.labor) {
        const key = cleanLaborKey(entry.laborKey);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const hours = roundHours(entry.hours);
        if (!(hours > 0)) continue;
        labor.push({ laborKey: key, label: laborTypeLabel(key), source: "bucket", hours });
      }
    }
    out.push({
      itemId: line.itemId != null && Number.isInteger(line.itemId) && line.itemId > 0 ? line.itemId : null,
      partNumber,
      description,
      qty: Math.round(qty * 10000) / 10000,
      unit,
      unitCost: roundMoney(unitCost),
      kind: line.kind === "labor" ? "labor" : "part",
      labor,
    });
  }
  return { ok: true, lines: out };
}

function standaloneItemIds(
  muscles: readonly { entries: readonly { itemId: number; source: "bucket" | "standalone" }[] }[],
): Set<number> {
  const ids = new Set<number>();
  for (const muscle of muscles) {
    for (const entry of muscle.entries) {
      if (entry.source === "standalone") ids.add(entry.itemId);
    }
  }
  return ids;
}

function cleanLaborKey(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "")
    .slice(0, 40);
}

function roundBuilderNumber(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + 1e-9) * 100) / 100;
}

export type FrameBox = {
  id: string;
  kind: "area" | "system" | "zone" | "shell";
  refId: number;
  name: string;
  parentId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  explicitW: number | null;
  explicitH: number | null;
};

export function layoutBoardFrames(input: {
  areas: readonly { id: number; name: string; x: number; y: number; width?: number | null; height?: number | null }[];
  systems: readonly { id: number; name: string; areaId: number; x: number; y: number; width?: number | null; height?: number | null }[];
  zones: readonly { id: number; name: string; systemId: number; x: number; y: number; width?: number | null; height?: number | null }[];
  shells: readonly { id: number; name: string; zoneId: number; x: number; y: number; sortOrder?: number }[];
  flowLinks?: readonly { fromId: number; toId: number }[];
  items: readonly { shellId: number | null; x: number; y: number }[];
  muscles: readonly { shellId: number; x: number; y: number }[];
  pinned?: readonly string[];
  anchorId?: string | null;
}): FrameBox[] {
  const packed = packShellTiles({
    zones: input.zones,
    shells: input.shells.map((shell) => ({
      id: shell.id,
      zoneId: shell.zoneId,
      sortOrder: shell.sortOrder ?? shell.id,
    })),
    links: input.flowLinks ?? [],
  });
  const nodes: LayoutNode[] = [
    ...input.areas.map((area) => ({
      id: `area-${area.id}`,
      kind: "area" as const,
      refId: area.id,
      name: area.name,
      parentId: null,
      x: area.x,
      y: area.y,
      w: 0,
      h: 0,
      explicitW: finiteSize(area.width),
      explicitH: finiteSize(area.height),
    })),
    ...input.systems.map((system) => ({
      id: `system-${system.id}`,
      kind: "system" as const,
      refId: system.id,
      name: system.name,
      parentId: `area-${system.areaId}`,
      x: system.x,
      y: system.y,
      w: 0,
      h: 0,
      explicitW: finiteSize(system.width),
      explicitH: finiteSize(system.height),
    })),
    ...input.zones.map((zone) => ({
      id: `zone-${zone.id}`,
      kind: "zone" as const,
      refId: zone.id,
      name: zone.name,
      parentId: `system-${zone.systemId}`,
      x: zone.x,
      y: zone.y,
      w: 0,
      h: 0,
      explicitW: finiteSize(zone.width),
      explicitH: finiteSize(zone.height),
    })),
    ...input.shells.map((shell) => {
      const at = packed.get(shell.id) ?? { x: shell.x, y: shell.y };
      return {
        id: `shell-${shell.id}`,
        kind: "shell" as const,
        refId: shell.id,
        name: shell.name,
        parentId: `zone-${shell.zoneId}`,
        x: at.x,
        y: at.y,
        w: SHELL_TILE_W,
        h: SHELL_TILE_H,
        explicitW: SHELL_TILE_W,
        explicitH: SHELL_TILE_H,
      };
    }),
  ];
  return settleLayout(nodes, { pad: FRAME_PAD, head: FRAME_HEAD, pinned: input.pinned, anchorId: input.anchorId });
}

function finiteSize(value: number | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export const DROP_ON_SHELL_MESSAGE = "Drop the part on a shell.";

/**
 * One area, one system, and one zone: a small job. The board then shows only
 * the shell tiles. The frames stay in the data and come back on their own
 * when a second area, system, or zone exists.
 */
export function isSimpleBoard(input: {
  areas: readonly unknown[];
  systems: readonly unknown[];
  zones: readonly unknown[];
}): boolean {
  return input.areas.length === 1 && input.systems.length === 1 && input.zones.length === 1;
}

/** Simple view: drop the area, system, and zone boxes. Shell tiles keep their place and lose the hidden parent. */
export function simpleViewFrames<T extends { kind: string; parentId: string | null }>(frames: readonly T[]): T[] {
  return frames.filter((frame) => frame.kind === "shell").map((frame) => ({ ...frame, parentId: null }));
}

/**
 * What a part dropped or placed does. With a shell it goes in. With no shell
 * on the whole board, the first shell is made for it. With shells but none
 * picked, the user is told to pick one.
 */
export function partPlacePlan(input: { shellId: number | null; shellCount: number }): "place" | "new-shell" | "pick-shell" {
  if (input.shellId != null && input.shellId > 0) return "place";
  return input.shellCount === 0 ? "new-shell" : "pick-shell";
}

/** The zone a new shell should go in: the one the selected frame is in or is. Null lets the server pick the first zone. */
export function zoneForNewShell(
  board: {
    systems: readonly { id: number; areaId: number }[];
    zones: readonly { id: number; systemId: number }[];
    shells: readonly { id: number; zoneId: number }[];
  },
  frameId: string | null,
): number | null {
  const match = /^(area|system|zone|shell)-(\d+)$/.exec(frameId ?? "");
  if (!match) return null;
  const id = Number(match[2]);
  if (match[1] === "shell") return board.shells.find((row) => row.id === id)?.zoneId ?? null;
  if (match[1] === "zone") return board.zones.find((row) => row.id === id)?.id ?? null;
  if (match[1] === "system") return board.zones.find((row) => row.systemId === id)?.id ?? null;
  const inArea = new Set(board.systems.filter((row) => row.areaId === id).map((row) => row.id));
  return board.zones.find((row) => inArea.has(row.systemId))?.id ?? null;
}
