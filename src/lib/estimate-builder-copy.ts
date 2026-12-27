/**
 * Deep copy for the estimate builder. A copy duplicates the subtree:
 * child frames, each shell's parts and labor, quantities, and links that
 * stay inside the subtree. A link that leaves the subtree is dropped.
 * New ids, names with " (copy)", and new unpurchased lines. Purchased
 * status, who bought it, and when, are not copied. Paste is not a major
 * import and does not ask for step-up.
 */
import type { FrameKind } from "./estimate-builder-pin.ts";

export type CopyFrame = {
  id: number;
  name: string;
  x: number;
  y: number;
  sortOrder: number;
  width: number | null;
  height: number | null;
};

export type CopyArea = CopyFrame;
export type CopySystem = CopyFrame & { areaId: number };
export type CopyZone = CopyFrame & { systemId: number };
export type CopyShell = {
  id: number;
  zoneId: number;
  sectionId: number | null;
  name: string;
  shellType: string;
  x: number;
  y: number;
  sortOrder: number;
  attributes: { key: string; value: string }[];
};

export type CopyItem = {
  id: number;
  shellId: number | null;
  partId: number | null;
  sourceKind: "part" | "assembly";
  partNumber: string;
  name: string;
  x: number;
  y: number;
  unit: string;
  unitCost: number;
  qty: number;
  belongsTo: string;
  powerZone: string;
  loadAmps: number;
  loadType: "AC" | "DC";
  receives: string[];
  sends: string[];
  capabilities: { key: string; value: string }[];
};

export type CopyLine = {
  builderItemId: number | null;
  purchased: boolean;
  purchasedAt: string | null;
  purchasedBy: string | null;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  sortOrder: number;
  notes: string;
  hours: {
    eng: number;
    engOt: number;
    shop: number;
    suDb: number;
    suDbOt: number;
    sb: number;
    sbOt: number;
    shopWire: number;
  };
};

export type CopyMuscle = {
  id: number;
  shellId: number;
  laborKey: string;
  label: string;
  x: number;
  y: number;
  entries: { itemId: number; source: "bucket" | "standalone"; hours: number; qty: number; label: string }[];
};

export type CopyBoard = {
  areas: readonly CopyArea[];
  systems: readonly CopySystem[];
  zones: readonly CopyZone[];
  shells: readonly CopyShell[];
  items: readonly CopyItem[];
  links: readonly { fromId: number; toId: number; fromSlot: number; toSlot: number }[];
  muscles: readonly CopyMuscle[];
  flowLinks: readonly { kind: "shell" | "system"; fromId: number; toId: number }[];
  muscleLinks: readonly { fromId: number; toId: number; complementPct: number }[];
  lines: readonly CopyLine[];
};

export type CopyPlan = {
  areas: CopyArea[];
  systems: CopySystem[];
  zones: CopyZone[];
  shells: CopyShell[];
  items: CopyItem[];
  links: { fromId: number; toId: number; fromSlot: number; toSlot: number }[];
  muscles: CopyMuscle[];
  flowLinks: { kind: "shell" | "system"; fromId: number; toId: number }[];
  muscleLinks: { fromId: number; toId: number; complementPct: number }[];
  lines: (CopyLine & { purchased: false; purchasedAt: null; purchasedBy: null })[];
  rootKind: FrameKind;
  rootId: number;
  droppedEdges: number;
  sourceCents: number;
  totalCents: number;
};

export type MenuAction = "copy" | "paste" | "duplicate" | "rename" | "pin" | "autofit" | "delete";

export type MenuEntry = { id: MenuAction; label: string; disabled: boolean };

const HOUR_ZERO = { eng: 0, engOt: 0, shop: 0, suDb: 0, suDbOt: 0, sb: 0, sbOt: 0, shopWire: 0 };

/** Extended price in cents. Unit cost is rounded to the cent first. */
export function extendedCents(qty: number, unitCost: number): number {
  const cost = Math.round((Number(unitCost) + 1e-9) * 100) / 100;
  const q = Number(qty);
  if (!Number.isFinite(cost) || !Number.isFinite(q)) return 0;
  return Math.round((q * cost + 1e-9) * 100);
}

export function sumCents(rows: readonly { qty: number; unitCost: number }[]): number {
  return rows.reduce((sum, row) => sum + extendedCents(row.qty, row.unitCost), 0);
}

export function centCost(unitCost: number): number {
  const cost = Number(unitCost);
  if (!Number.isFinite(cost) || cost < 0) return 0;
  return Math.round((cost + 1e-9) * 100) / 100;
}

/** "Panel" -> "Panel (copy)". The next one is "Panel (copy 2)". */
export function copyName(name: string, taken: readonly string[]): string {
  const base = name.replace(/ \(copy(?: \d+)?\)$/, "").trim().slice(0, 70) || "Copy";
  const used = new Set(taken);
  const first = `${base} (copy)`.slice(0, 80);
  if (!used.has(first)) return first;
  let n = 2;
  while (used.has(`${base} (copy ${n})`.slice(0, 80))) n += 1;
  return `${base} (copy ${n})`.slice(0, 80);
}

export function copyDragModifier(input: { ctrlKey: boolean; altKey: boolean }): boolean {
  return input.ctrlKey || input.altKey;
}

export function builderKeyAction(input: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): "copy" | "paste" | "duplicate" | null {
  if (input.altKey || (!input.ctrlKey && !input.metaKey)) return null;
  const key = input.key.toLowerCase();
  if (key === "c") return "copy";
  if (key === "v") return "paste";
  if (key === "d") return "duplicate";
  return null;
}

export function canPaste(clip: FrameKind | null, target: "canvas" | FrameKind): boolean {
  if (!clip) return false;
  if (clip === "area") return target === "canvas" || target === "area";
  if (clip === "system") return target === "area" || target === "system";
  if (clip === "zone") return target === "system" || target === "zone" || target === "area";
  return target === "zone" || target === "shell" || target === "system";
}

export function menuEntries(input: {
  editable: boolean;
  target: "canvas" | FrameKind;
  pinned: boolean;
  clip: FrameKind | null;
}): MenuEntry[] {
  if (!input.editable) {
    if (input.target === "canvas") return [];
    return [{ id: "copy", label: "Copy", disabled: false }];
  }
  if (input.target === "canvas") {
    return [{ id: "paste", label: "Paste", disabled: !canPaste(input.clip, "canvas") }];
  }
  const rows: MenuEntry[] = [
    { id: "copy", label: "Copy", disabled: false },
    { id: "paste", label: "Paste", disabled: !canPaste(input.clip, input.target) },
    { id: "duplicate", label: "Duplicate", disabled: false },
    { id: "rename", label: "Rename", disabled: false },
    { id: "pin", label: input.pinned ? "Unpin" : "Pin", disabled: false },
  ];
  if (input.target !== "shell") rows.push({ id: "autofit", label: "Auto-fit", disabled: input.pinned });
  rows.push({ id: "delete", label: "Delete", disabled: false });
  return rows;
}

/** Flip the menu when it would leave the viewport. Clamp if it is still too wide. */
export function placeMenu(input: {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { x: number; y: number } {
  const margin = input.margin ?? 8;
  const roomX = Math.max(margin, input.viewportWidth - input.menuWidth - margin);
  const roomY = Math.max(margin, input.viewportHeight - input.menuHeight - margin);
  let x = input.x;
  let y = input.y;
  if (x + input.menuWidth > input.viewportWidth - margin) x = input.x - input.menuWidth;
  if (y + input.menuHeight > input.viewportHeight - margin) y = input.y - input.menuHeight;
  return {
    x: Math.min(roomX, Math.max(margin, x)),
    y: Math.min(roomY, Math.max(margin, y)),
  };
}

export type ContentCounts = { systems: number; zones: number; shells: number; lines: number };

export function contentCounts(board: CopyBoard, kind: FrameKind, id: number): ContentCounts {
  const subtree = collect(board, kind, id);
  return {
    systems: kind === "system" ? 0 : subtree.systems.length,
    zones: kind === "zone" ? 0 : subtree.zones.length,
    shells: kind === "shell" ? 0 : subtree.shells.length,
    lines: subtree.items.length,
  };
}

export function deleteNeedsStep(kind: FrameKind, counts: ContentCounts): boolean {
  return kind === "area" && counts.systems + counts.zones + counts.shells + counts.lines > 0;
}

export function deleteSummary(kind: FrameKind, name: string, counts: ContentCounts): string {
  const label = name.trim() || kind;
  const bits = [
    counts.systems ? `${counts.systems} ${counts.systems === 1 ? "system" : "systems"}` : "",
    counts.zones ? `${counts.zones} ${counts.zones === 1 ? "zone" : "zones"}` : "",
    counts.shells ? `${counts.shells} ${counts.shells === 1 ? "shell" : "shells"}` : "",
    counts.lines ? `${counts.lines} ${counts.lines === 1 ? "line" : "lines"}` : "",
  ].filter(Boolean);
  if (!bits.length) return `Delete ${label}?`;
  return `${label} holds ${bits.join(", ")}. Delete them too? Purchased lines stay on the estimate.`;
}

type Subtree = {
  areas: CopyArea[];
  systems: CopySystem[];
  zones: CopyZone[];
  shells: CopyShell[];
  items: CopyItem[];
  muscles: CopyMuscle[];
};

function collect(board: CopyBoard, kind: FrameKind, id: number): Subtree {
  const areas = kind === "area" ? board.areas.filter((row) => row.id === id) : [];
  const areaIds = new Set(areas.map((row) => row.id));
  const systems =
    kind === "system"
      ? board.systems.filter((row) => row.id === id)
      : board.systems.filter((row) => areaIds.has(row.areaId));
  const systemIds = new Set(systems.map((row) => row.id));
  const zones =
    kind === "zone"
      ? board.zones.filter((row) => row.id === id)
      : board.zones.filter((row) => systemIds.has(row.systemId));
  const zoneIds = new Set(zones.map((row) => row.id));
  const shells =
    kind === "shell"
      ? board.shells.filter((row) => row.id === id)
      : board.shells.filter((row) => zoneIds.has(row.zoneId));
  const shellIds = new Set(shells.map((row) => row.id));
  return {
    areas,
    systems,
    zones,
    shells,
    items: board.items.filter((row) => row.shellId != null && shellIds.has(row.shellId)),
    muscles: board.muscles.filter((row) => shellIds.has(row.shellId)),
  };
}

function shiftPoint<T extends { x: number; y: number }>(row: T, dx: number, dy: number): T {
  return { ...row, x: row.x + dx, y: row.y + dy };
}

export function besideRoot(
  root: { x: number; y: number; w: number; h: number },
  obstacles: readonly { x: number; y: number; w: number; h: number }[],
): { dx: number; dy: number } {
  const step = Math.max(24, root.w + 24);
  let dx = step;
  const dy = 0;
  for (let guard = 0; guard < 24; guard += 1) {
    const box = { x: root.x + dx, y: root.y + dy, w: root.w, h: root.h };
    const hit = obstacles.some(
      (other) => box.x < other.x + other.w && box.x + box.w > other.x && box.y < other.y + other.h && box.y + box.h > other.y,
    );
    if (!hit) return { dx, dy };
    dx += step;
  }
  return { dx, dy };
}

export function planDeepCopy(
  board: CopyBoard,
  input: {
    kind: FrameKind;
    id: number;
    dx: number;
    dy: number;
    target?: { kind: "canvas" | FrameKind; id: number | null };
  },
): { ok: true; plan: CopyPlan } | { ok: false; error: string } {
  const subtree = collect(board, input.kind, input.id);
  const root =
    input.kind === "area"
      ? subtree.areas[0]
      : input.kind === "system"
        ? subtree.systems[0]
        : input.kind === "zone"
          ? subtree.zones[0]
          : subtree.shells[0];
  if (!root) return { ok: false, error: "That frame is not on this estimate." };
  const target = resolveTarget(board, input.kind, input.target);
  if (!target.ok) return target;

  let seq = -1;
  const take = () => {
    seq -= 1;
    return seq;
  };
  const names = new Set<string>([
    ...board.areas.map((row) => row.name),
    ...board.systems.map((row) => row.name),
    ...board.zones.map((row) => row.name),
    ...board.shells.map((row) => row.name),
  ]);
  const areaIds = new Map<number, number>();
  const systemIds = new Map<number, number>();
  const zoneIds = new Map<number, number>();
  const shellIds = new Map<number, number>();
  const itemIds = new Map<number, number>();
  const muscleIds = new Map<number, number>();

  const areas = subtree.areas.map((row) => {
    const id = take();
    areaIds.set(row.id, id);
    const name = copyName(row.name, [...names]);
    names.add(name);
    return shiftPoint({ ...row, id, name }, input.dx, input.dy);
  });
  const systems = subtree.systems.map((row) => {
    const id = take();
    systemIds.set(row.id, id);
    const name = copyName(row.name, [...names]);
    names.add(name);
    const areaId = input.kind === "system" && target.parentId != null ? target.parentId : (areaIds.get(row.areaId) ?? row.areaId);
    return shiftPoint({ ...row, id, name, areaId }, input.dx, input.dy);
  });
  const zones = subtree.zones.map((row) => {
    const id = take();
    zoneIds.set(row.id, id);
    const name = copyName(row.name, [...names]);
    names.add(name);
    const systemId = input.kind === "zone" && target.parentId != null ? target.parentId : (systemIds.get(row.systemId) ?? row.systemId);
    return shiftPoint({ ...row, id, name, systemId }, input.dx, input.dy);
  });
  const shells = subtree.shells.map((row) => {
    const id = take();
    shellIds.set(row.id, id);
    const name = copyName(row.name, [...names]);
    names.add(name);
    const zoneId = input.kind === "shell" && target.parentId != null ? target.parentId : (zoneIds.get(row.zoneId) ?? row.zoneId);
    return shiftPoint(
      { ...row, id, name, zoneId, sectionId: null, attributes: row.attributes.map((attr) => ({ ...attr })) },
      input.dx,
      input.dy,
    );
  });
  const shellIdSet = new Set(subtree.shells.map((row) => row.id));
  const itemIdSet = new Set(subtree.items.map((row) => row.id));
  const items = subtree.items.map((row) => {
    const id = take();
    itemIds.set(row.id, id);
    return shiftPoint(
      {
        ...row,
        id,
        shellId: row.shellId == null ? null : (shellIds.get(row.shellId) ?? null),
        unitCost: centCost(row.unitCost),
        receives: [...row.receives],
        sends: [...row.sends],
        capabilities: row.capabilities.map((cap) => ({ ...cap })),
      },
      input.dx,
      input.dy,
    );
  });
  const muscles = subtree.muscles.map((row) => {
    const id = take();
    muscleIds.set(row.id, id);
    return shiftPoint(
      {
        ...row,
        id,
        shellId: shellIds.get(row.shellId) ?? row.shellId,
        entries: row.entries
          .filter((entry) => itemIds.has(entry.itemId))
          .map((entry) => ({ ...entry, itemId: itemIds.get(entry.itemId) ?? entry.itemId })),
      },
      input.dx,
      input.dy,
    );
  });

  let droppedEdges = 0;
  const links = board.links.flatMap((link) => {
    const inside = itemIdSet.has(link.fromId) && itemIdSet.has(link.toId);
    const touches = itemIdSet.has(link.fromId) || itemIdSet.has(link.toId);
    if (!touches) return [];
    if (!inside) {
      droppedEdges += 1;
      return [];
    }
    return [{ ...link, fromId: itemIds.get(link.fromId) ?? link.fromId, toId: itemIds.get(link.toId) ?? link.toId }];
  });
  const flowLinks = board.flowLinks.flatMap((link) => {
    const ids = link.kind === "shell" ? shellIds : systemIds;
    const sourceIds = link.kind === "shell" ? shellIdSet : new Set(subtree.systems.map((row) => row.id));
    const inside = sourceIds.has(link.fromId) && sourceIds.has(link.toId);
    const touches = sourceIds.has(link.fromId) || sourceIds.has(link.toId);
    if (!touches) return [];
    if (!inside) {
      droppedEdges += 1;
      return [];
    }
    return [{ kind: link.kind, fromId: ids.get(link.fromId) ?? link.fromId, toId: ids.get(link.toId) ?? link.toId }];
  });
  const muscleIdSet = new Set(subtree.muscles.map((row) => row.id));
  const muscleLinks = board.muscleLinks.flatMap((link) => {
    const inside = muscleIdSet.has(link.fromId) && muscleIdSet.has(link.toId);
    const touches = muscleIdSet.has(link.fromId) || muscleIdSet.has(link.toId);
    if (!touches) return [];
    if (!inside) {
      droppedEdges += 1;
      return [];
    }
    return [{
      fromId: muscleIds.get(link.fromId) ?? link.fromId,
      toId: muscleIds.get(link.toId) ?? link.toId,
      complementPct: link.complementPct,
    }];
  });

  const lineByNewItem = new Map<number, CopyLine>();
  for (const line of board.lines) {
    if (line.builderItemId == null || !itemIdSet.has(line.builderItemId) || lineByNewItem.has(itemIds.get(line.builderItemId) ?? 0)) continue;
    const nextId = itemIds.get(line.builderItemId);
    if (nextId != null) lineByNewItem.set(nextId, line);
  }
  const shellName = new Map(shells.map((row) => [row.id, row.name]));
  const lines = items.map((item) => {
    const source = lineByNewItem.get(item.id);
    const hours = source?.hours ?? HOUR_ZERO;
    return {
      builderItemId: item.id,
      purchased: false as const,
      purchasedAt: null,
      purchasedBy: null,
      section: (item.shellId != null ? shellName.get(item.shellId) : source?.section) || source?.section || "Section",
      partNumber: source?.partNumber || item.partNumber,
      description: source?.description || item.name,
      qty: source?.qty ?? item.qty,
      unit: source?.unit || item.unit || "ea",
      unitCost: centCost(source?.unitCost ?? item.unitCost),
      sortOrder: source?.sortOrder ?? 0,
      notes: source?.notes ?? "",
      hours: { ...hours },
    };
  });
  const rootId =
    input.kind === "area"
      ? (areaIds.get(input.id) ?? 0)
      : input.kind === "system"
        ? (systemIds.get(input.id) ?? 0)
        : input.kind === "zone"
          ? (zoneIds.get(input.id) ?? 0)
          : (shellIds.get(input.id) ?? 0);
  const sourceRows = subtree.items.map((item) => {
    const line = board.lines.find((row) => row.builderItemId === item.id);
    return { qty: line?.qty ?? item.qty, unitCost: line?.unitCost ?? item.unitCost };
  });
  const sourceCents = sumCents(sourceRows);
  const totalCents = sumCents(lines);
  return {
    ok: true,
    plan: {
      areas,
      systems,
      zones,
      shells,
      items,
      links,
      muscles,
      flowLinks,
      muscleLinks,
      lines,
      rootKind: input.kind,
      rootId,
      droppedEdges,
      sourceCents,
      totalCents,
    },
  };
}

function resolveTarget(
  board: CopyBoard,
  kind: FrameKind,
  target: { kind: "canvas" | FrameKind; id: number | null } | undefined,
): { ok: true; parentId: number | null } | { ok: false; error: string } {
  if (!target || target.kind === "canvas") {
    if (kind !== "area") return { ok: false, error: "Paste that onto a frame that can hold it." };
    return { ok: true, parentId: null };
  }
  if (kind === "area") return { ok: true, parentId: null };
  if (kind === "system") {
    if (target.kind === "area" && board.areas.some((row) => row.id === target.id)) return { ok: true, parentId: target.id };
    if (target.kind === "system") {
      const system = board.systems.find((row) => row.id === target.id);
      if (system) return { ok: true, parentId: system.areaId };
    }
    return { ok: false, error: "Paste a system into an area." };
  }
  if (kind === "zone") {
    if (target.kind === "system" && board.systems.some((row) => row.id === target.id)) return { ok: true, parentId: target.id };
    if (target.kind === "zone") {
      const zone = board.zones.find((row) => row.id === target.id);
      if (zone) return { ok: true, parentId: zone.systemId };
    }
    if (target.kind === "area") {
      const system = board.systems.find((row) => row.areaId === target.id);
      if (system) return { ok: true, parentId: system.id };
    }
    return { ok: false, error: "Paste a zone into a system." };
  }
  if (target.kind === "zone" && board.zones.some((row) => row.id === target.id)) return { ok: true, parentId: target.id };
  if (target.kind === "shell") {
    const shell = board.shells.find((row) => row.id === target.id);
    if (shell) return { ok: true, parentId: shell.zoneId };
  }
  if (target.kind === "system") {
    const zone = board.zones.find((row) => row.systemId === target.id);
    if (zone) return { ok: true, parentId: zone.id };
    return { ok: false, error: "Add a zone before pasting a shell into that system." };
  }
  return { ok: false, error: "Paste a shell into a zone." };
}
