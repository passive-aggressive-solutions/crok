/**
 * Org chart built from shop roles and the people each role is applied to.
 * A stored rank wins. A reports-to slug wins over rank when it names another role.
 * Pure: the server loads rows, the screen only draws this model.
 */

import { canonicalRoleKey, defaultRankFor } from "./contract-review-core.ts";

export type OrgIcon =
  | "crown"
  | "shield"
  | "code"
  | "landmark"
  | "briefcase"
  | "clipboard"
  | "calculator"
  | "eye"
  | "monitor"
  | "pen"
  | "users";

export type OrgRoleInput = {
  slug: string;
  label: string;
  /** shop_roles.rank. Null when the cell is blank. */
  rank: number | null;
  /** Parent role slug when the shop has defined one. */
  reportsTo?: string | null;
};

export type OrgPersonInput = {
  id: number;
  name: string;
  office: string;
  roleSlug: string;
};

export type OrgPerson = {
  id: number;
  name: string;
  initials: string;
  office: string;
  /** Other role titles this person also holds. */
  alsoIn: string[];
};

export type OrgNode = {
  slug: string;
  label: string;
  level: number;
  icon: OrgIcon;
  empty: boolean;
  people: OrgPerson[];
  parentSlug: string | null;
  /** Manager card or a shared group. Role cards leave this unset. */
  kind?: "manager" | "group";
  /** The manager this card reports to. A manager card's own id. Null for a top group. */
  leadId?: number | null;
  /** Words on the card. Rank stays the fallback so a role card still says its rank. */
  caption?: string;
};

export type StaffPerson = {
  id: number;
  name: string;
  office: string;
  roleSlug: string;
  roleLabel: string;
  isManager: boolean;
  supervisorId: number | null;
  /** Accepted and ignored. Two people at 100 and 50 lay out the same. */
  weight?: number | null;
};

export type OrgReader = {
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  employeeId: number;
};

/** Viewer is the floor. Owner, admin, and every other shop role sit above it. */
const VIEWER_LEVEL = 10;

/**
 * Ranks the contract table leaves blank. A stored shop_roles.rank still wins.
 * Project managers sit under the manager band and above estimators.
 */
const FALLBACK_RANK: Record<string, number> = {
  developer: 90,
  it_admin: 55,
  project_manager: 50,
  cad_manager: 40,
  manufacturing_manager: 40,
  it: 30,
  viewer: VIEWER_LEVEL,
};

const LEAD = ["owner", "admin", "president", "developer"];

export const ORG_CARD_W = 232;
export const ORG_GAP_X = 36;
export const ORG_GAP_Y = 72;
const HEAD = 64;
const ROW = 36;
const PAD = 12;

export const ORG_CHART_DENIED = "Org chart is for people on the viewer role or above.";

export type OrgColors = {
  bg: string;
  card: string;
  border: string;
  fg: string;
  muted: string;
  line: string;
};

/** Paper colors for print and PDF. Dark ink, not a theme color, so a printout stays readable. */
export const ORG_PAPER: OrgColors = {
  bg: "#f7f6f3",
  card: "#ffffff",
  border: "#1f242b",
  fg: "#1a1d21",
  muted: "#3e4650",
  line: "#1f242b",
};

export type DrawOp =
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill: string; stroke: string; dash: boolean }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string }
  | { kind: "text"; x: number; y: number; text: string; fill: string; size: number; weight: number }
  | { kind: "circle"; x: number; y: number; r: number; fill: string; stroke: string };

export type OrgPlace = { slug: string; x: number; y: number; w: number; h: number };
export type OrgEdge = { x1: number; y1: number; x2: number; y2: number };
export type OrgLayout = { width: number; height: number; nodes: OrgPlace[]; edges: OrgEdge[] };

export function orgInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export function roleLevel(slug: string, label: string, stored: number | null): number {
  if (stored != null && Number.isFinite(stored)) return stored;
  const known = defaultRankFor(slug, label);
  if (known != null) return known;
  const keys = [canonicalRoleKey(slug), canonicalRoleKey(label)].filter(Boolean);
  for (const key of keys) {
    const rank = FALLBACK_RANK[key];
    if (rank != null) return rank;
  }
  const blob = keys.join(" ");
  if (/project_manager/.test(blob) || keys.includes("pm")) return 50;
  if (/manager|supervisor|director/.test(blob)) return 60;
  return 15;
}

export function roleMeetsViewer(role: string | null | undefined): boolean {
  const key = canonicalRoleKey(String(role ?? ""));
  if (!key || key === "none") return false;
  return roleLevel(key, key, null) >= VIEWER_LEVEL;
}

/** Owner, a developer seat, or an employee whose role is viewer or above. */
export function canReadOrgChart(me: OrgReader): boolean {
  if (me.isOwner) return true;
  if (!roleMeetsViewer(me.role)) return false;
  if (me.isDeveloper) return true;
  return me.employeeId > 0;
}

export function orgIcon(slug: string, label: string): OrgIcon {
  const keys = new Set([canonicalRoleKey(slug), canonicalRoleKey(label)].filter(Boolean));
  if (keys.has("owner")) return "crown";
  if (keys.has("admin")) return "shield";
  if (keys.has("developer")) return "code";
  if (keys.has("president")) return "landmark";
  if (keys.has("viewer")) return "eye";
  if (keys.has("it") || keys.has("it_admin")) return "monitor";
  if (keys.has("estimator") || keys.has("chief_estimator")) return "calculator";
  if (keys.has("cad_manager") || keys.has("engineering_supervisor")) return "pen";
  if ([...keys].some((key) => key.includes("project_manager") || key === "pm")) return "clipboard";
  if ([...keys].some((key) => /manager|supervisor|director/.test(key))) return "briefcase";
  return "users";
}

export function orgCardHeight(people: number, empty: boolean, expanded: boolean): number {
  if (empty) return HEAD + 3 * ROW + PAD;
  const shown = expanded ? people : Math.min(people, 3);
  const more = !expanded && people > 3 ? 1 : 0;
  return HEAD + Math.max(3, shown + more) * ROW + PAD;
}

export function orgPeopleShown(count: number, expanded: boolean): number {
  if (expanded) return count;
  return Math.min(count, 3);
}

export function personMatches(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return name.toLowerCase().includes(q);
}

function leadOf(group: { slug: string; label: string }[]): string {
  for (const pin of LEAD) {
    const hit = group.find((item) => canonicalRoleKey(item.slug) === pin || canonicalRoleKey(item.label) === pin);
    if (hit) return hit.slug;
  }
  const sorted = [...group].sort((a, b) => a.label.localeCompare(b.label) || a.slug.localeCompare(b.slug));
  return sorted[0]?.slug ?? "";
}

function compareNodes(a: OrgNode, b: OrgNode): number {
  if (a.level !== b.level) return b.level - a.level;
  const ai = LEAD.indexOf(canonicalRoleKey(a.slug));
  const bi = LEAD.indexOf(canonicalRoleKey(b.slug));
  if (ai !== -1 || bi !== -1) {
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    if (ai !== bi) return ai - bi;
  }
  return a.label.localeCompare(b.label) || a.slug.localeCompare(b.slug);
}

function walksTo(start: string, parent: Map<string, string | null>, target: string): boolean {
  let cursor: string | null = start;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === target || seen.has(cursor)) return cursor === target || seen.has(cursor);
    seen.add(cursor);
    cursor = parent.get(cursor) ?? null;
  }
  return false;
}

function hasCycle(slug: string, parent: Map<string, string | null>): boolean {
  return walksTo(parent.get(slug) ?? "", parent, slug);
}

export function buildOrgChart(roles: readonly OrgRoleInput[], people: readonly OrgPersonInput[]): OrgNode[] {
  const clean: OrgRoleInput[] = [];
  const seen = new Set<string>();
  for (const role of roles) {
    const slug = role.slug.trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    clean.push({
      slug,
      label: role.label.trim() || slug,
      rank: role.rank == null || !Number.isFinite(role.rank) ? null : role.rank,
      reportsTo: role.reportsTo?.trim() || null,
    });
  }
  for (const person of people) {
    const slug = person.roleSlug.trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    clean.push({ slug, label: slug.replace(/_/g, " "), rank: null, reportsTo: null });
  }

  const leveled = clean.map((role) => ({
    ...role,
    level: roleLevel(role.slug, role.label, role.rank),
  }));
  const bySlug = new Map(leveled.map((role) => [role.slug, role]));

  function rankParent(slug: string): string | null {
    const role = bySlug.get(slug);
    if (!role) return null;
    const higher = leveled.filter((item) => item.slug !== slug && item.level > role.level);
    if (!higher.length) return null;
    const closest = Math.min(...higher.map((item) => item.level));
    const lead = leadOf(higher.filter((item) => item.level === closest));
    return lead && lead !== slug ? lead : null;
  }

  function chosen(slug: string): string | null {
    const role = bySlug.get(slug);
    if (!role) return null;
    const explicit = role.reportsTo?.trim() ?? "";
    if (explicit && explicit !== slug && bySlug.has(explicit)) return explicit;
    return rankParent(slug);
  }

  const parent = new Map<string, string | null>();
  for (const role of leveled) parent.set(role.slug, chosen(role.slug));
  for (let guard = leveled.length + 1; guard > 0; guard -= 1) {
    let changed = false;
    for (const role of leveled) {
      if (!hasCycle(role.slug, parent)) continue;
      const next = rankParent(role.slug);
      parent.set(role.slug, next);
      if (hasCycle(role.slug, parent)) parent.set(role.slug, null);
      changed = true;
    }
    if (!changed) break;
  }

  const labels = new Map(leveled.map((role) => [role.slug, role.label]));
  const grouped = new Map<string, OrgPersonInput[]>();
  for (const person of people) {
    const slug = person.roleSlug.trim();
    const name = person.name.trim();
    if (!slug || !name || !Number.isFinite(person.id)) continue;
    const list = grouped.get(slug) ?? [];
    if (!list.some((item) => item.id === person.id)) list.push({ ...person, name, office: person.office.trim(), roleSlug: slug });
    grouped.set(slug, list);
  }
  const held = new Map<number, string[]>();
  for (const [slug, list] of grouped) {
    for (const person of list) {
      const rolesFor = held.get(person.id) ?? [];
      if (!rolesFor.includes(slug)) rolesFor.push(slug);
      held.set(person.id, rolesFor);
    }
  }

  const nodes: OrgNode[] = leveled.map((role) => {
    const rows = grouped.get(role.slug) ?? [];
    const assigned: OrgPerson[] = rows
      .map((person) => ({
        id: person.id,
        name: person.name,
        initials: orgInitials(person.name),
        office: person.office,
        alsoIn: (held.get(person.id) ?? [])
          .filter((slug) => slug !== role.slug)
          .map((slug) => labels.get(slug) ?? slug)
          .filter((label, index, all) => all.indexOf(label) === index)
          .sort((a, b) => a.localeCompare(b)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    return {
      slug: role.slug,
      label: role.label,
      level: role.level,
      icon: orgIcon(role.slug, role.label),
      empty: assigned.length === 0,
      people: assigned,
      parentSlug: parent.get(role.slug) ?? null,
    };
  });
  nodes.sort(compareNodes);
  return nodes;
}

/** Drop empty roles (children move up) and hide branches that are collapsed. */
export function applyOrgView(
  nodes: readonly OrgNode[],
  opts: { hideEmpty: boolean; collapsed: ReadonlySet<string> },
): OrgNode[] {
  let list = nodes.map((node) => ({ ...node, people: node.people.map((person) => ({ ...person, alsoIn: [...person.alsoIn] })) }));
  if (opts.hideEmpty) {
    const drop = new Set(list.filter((node) => node.empty).map((node) => node.slug));
    const by = new Map(list.map((node) => [node.slug, node]));
    for (const node of list) {
      let parentSlug = node.parentSlug;
      const seen = new Set<string>();
      while (parentSlug && drop.has(parentSlug) && !seen.has(parentSlug)) {
        seen.add(parentSlug);
        parentSlug = by.get(parentSlug)?.parentSlug ?? null;
      }
      node.parentSlug = parentSlug && !drop.has(parentSlug) ? parentSlug : null;
    }
    list = list.filter((node) => !node.empty);
  }
  const children = new Map<string, string[]>();
  for (const node of list) {
    if (!node.parentSlug || !list.some((item) => item.slug === node.parentSlug)) continue;
    const kids = children.get(node.parentSlug) ?? [];
    kids.push(node.slug);
    children.set(node.parentSlug, kids);
  }
  const hidden = new Set<string>();
  function hideUnder(slug: string) {
    for (const child of children.get(slug) ?? []) {
      if (hidden.has(child)) continue;
      hidden.add(child);
      hideUnder(child);
    }
  }
  for (const slug of opts.collapsed) {
    if (list.some((node) => node.slug === slug)) hideUnder(slug);
  }
  return list
    .filter((node) => !hidden.has(node.slug))
    .map((node) => ({
      ...node,
      parentSlug: node.parentSlug && !hidden.has(node.parentSlug) && list.some((item) => item.slug === node.parentSlug) ? node.parentSlug : null,
    }));
}

export function canArrangeOrgChart(me: { isOwner: boolean; role: string }): boolean {
  const role = me.role.trim().toLowerCase();
  return me.isOwner || role === "owner" || role === "admin";
}

export function orgMoveError(
  people: readonly { id: number; supervisorId: number | null; isManager: boolean }[],
  employeeId: number,
  supervisorId: number | null,
): string | null {
  const by = new Map(people.map((person) => [person.id, person]));
  if (!by.has(employeeId)) return "That person is not on this shop.";
  if (supervisorId == null) return null;
  if (supervisorId === employeeId) return "A person cannot report to themselves.";
  const supervisor = by.get(supervisorId);
  if (!supervisor) return "That manager is not on this shop.";
  if (!supervisor.isManager) return "Only a manager can be the supervisor.";
  const seen = new Set<number>();
  let cursor: number | null = supervisorId;
  while (cursor != null) {
    if (cursor === employeeId || seen.has(cursor)) return "That would make a reporting loop.";
    seen.add(cursor);
    cursor = by.get(cursor)?.supervisorId ?? null;
  }
  return null;
}

function nearestManager(byId: ReadonlyMap<number, StaffPerson>, id: number): number | null {
  const seen = new Set<number>();
  let cursor = byId.get(id)?.supervisorId ?? null;
  while (cursor != null && !seen.has(cursor)) {
    seen.add(cursor);
    const supervisor = byId.get(cursor);
    if (!supervisor) return null;
    if (supervisor.isManager) return supervisor.id;
    cursor = supervisor.supervisorId;
  }
  return null;
}

/** Managers are their own cards. Everyone else shares a card per manager and role. */
export function buildStaffOrg(people: readonly StaffPerson[]): OrgNode[] {
  const rows: StaffPerson[] = [];
  const seen = new Set<number>();
  for (const person of people) {
    const id = Number(person.id);
    const name = person.name.trim();
    if (!Number.isFinite(id) || id <= 0 || !name || seen.has(id)) continue;
    seen.add(id);
    rows.push({
      id,
      name,
      office: person.office.trim(),
      roleSlug: person.roleSlug.trim() || "viewer",
      roleLabel: person.roleLabel.trim() || "Viewer",
      isManager: person.isManager === true,
      supervisorId: person.supervisorId == null || !Number.isFinite(Number(person.supervisorId)) ? null : Number(person.supervisorId),
    });
  }
  const byId = new Map(rows.map((person) => [person.id, person]));
  for (const person of rows) {
    const chain = new Set<number>();
    let cursor = person.supervisorId;
    let ok = true;
    while (cursor != null) {
      if (cursor === person.id || chain.has(cursor) || !byId.has(cursor)) {
        ok = false;
        break;
      }
      chain.add(cursor);
      cursor = byId.get(cursor)?.supervisorId ?? null;
    }
    if (!ok) person.supervisorId = null;
  }

  const nodes: OrgNode[] = [];
  for (const person of rows) {
    if (!person.isManager) continue;
    const parentId = nearestManager(byId, person.id);
    nodes.push({
      slug: `m-${person.id}`,
      label: person.name,
      level: 0,
      icon: "briefcase",
      empty: false,
      people: [{ id: person.id, name: person.name, initials: orgInitials(person.name), office: person.office, alsoIn: [] }],
      parentSlug: parentId == null ? null : `m-${parentId}`,
      kind: "manager",
      leadId: person.id,
      caption: "Manager",
    });
  }

  const groups = new Map<string, StaffPerson[]>();
  for (const person of rows) {
    if (person.isManager) continue;
    const lead = nearestManager(byId, person.id);
    const key = `${lead ?? 0}:${person.roleSlug}`;
    const list = groups.get(key) ?? [];
    list.push(person);
    groups.set(key, list);
  }
  for (const [key, list] of groups) {
    const split = key.indexOf(":");
    const lead = Number(key.slice(0, split));
    const roleSlug = key.slice(split + 1);
    const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    nodes.push({
      slug: `g-${lead}-${roleSlug}`,
      label: sorted[0]?.roleLabel || roleSlug,
      level: 0,
      icon: "users",
      empty: false,
      people: sorted.map((person) => ({
        id: person.id,
        name: person.name,
        initials: orgInitials(person.name),
        office: person.office,
        alsoIn: [],
      })),
      parentSlug: lead > 0 ? `m-${lead}` : null,
      kind: "group",
      leadId: lead > 0 ? lead : null,
      caption: `Group · ${sorted.length}`,
    });
  }

  const bySlug = new Map(nodes.map((node) => [node.slug, node]));
  function depth(slug: string, trail: Set<string>): number {
    if (trail.has(slug)) return 0;
    trail.add(slug);
    const node = bySlug.get(slug);
    if (!node?.parentSlug || !bySlug.has(node.parentSlug)) return 0;
    return depth(node.parentSlug, trail) + 1;
  }
  for (const node of nodes) node.level = depth(node.slug, new Set());
  nodes.sort(compareNodes);
  return nodes;
}

export function layoutOrgChart(nodes: readonly OrgNode[], expanded: ReadonlySet<string>, opts?: { coequalRoots?: boolean }): OrgLayout {
  const by = new Map(nodes.map((node) => [node.slug, node]));
  const children = new Map<string, OrgNode[]>();
  const roots: OrgNode[] = [];
  for (const node of nodes) {
    const parentSlug = node.parentSlug && by.has(node.parentSlug) ? node.parentSlug : null;
    if (!parentSlug) roots.push(node);
    else {
      const kids = children.get(parentSlug) ?? [];
      kids.push(node);
      children.set(parentSlug, kids);
    }
  }
  const order = (a: OrgNode, b: OrgNode) => compareNodes(a, b);
  for (const kids of children.values()) kids.sort(order);
  roots.sort(order);

  const subW = new Map<string, number>();
  function measure(node: OrgNode): number {
    const kids = children.get(node.slug) ?? [];
    if (!kids.length) {
      subW.set(node.slug, ORG_CARD_W);
      return ORG_CARD_W;
    }
    const sum = kids.reduce((total, kid) => total + measure(kid), 0) + ORG_GAP_X * (kids.length - 1);
    const width = Math.max(ORG_CARD_W, sum);
    subW.set(node.slug, width);
    return width;
  }
  for (const root of roots) measure(root);

  const placed: (OrgPlace & { depth: number })[] = [];
  const depthMax = new Map<number, number>();
  function walk(node: OrgNode, left: number, depth: number) {
    const kids = children.get(node.slug) ?? [];
    const width = subW.get(node.slug) ?? ORG_CARD_W;
    const height = orgCardHeight(node.people.length, node.empty, expanded.has(node.slug));
    placed.push({ slug: node.slug, x: left + (width - ORG_CARD_W) / 2, y: 0, w: ORG_CARD_W, h: height, depth });
    depthMax.set(depth, Math.max(depthMax.get(depth) ?? 0, height));
    const kidsW = kids.reduce((total, kid) => total + (subW.get(kid.slug) ?? ORG_CARD_W), 0) + ORG_GAP_X * Math.max(0, kids.length - 1);
    let childLeft = left + (width - kidsW) / 2;
    for (const kid of kids) {
      walk(kid, childLeft, depth + 1);
      childLeft += (subW.get(kid.slug) ?? ORG_CARD_W) + ORG_GAP_X;
    }
  }
  let rootLeft = 0;
  for (const root of roots) {
    walk(root, rootLeft, 0);
    rootLeft += (subW.get(root.slug) ?? ORG_CARD_W) + ORG_GAP_X;
  }

  const yAt = new Map<number, number>();
  const coequal = Boolean(opts?.coequalRoots && roots.length > 1);
  let y = coequal ? 36 : 0;
  const maxDepth = placed.reduce((max, item) => Math.max(max, item.depth), 0);
  for (let depth = 0; depth <= maxDepth && placed.length; depth += 1) {
    yAt.set(depth, y);
    y += (depthMax.get(depth) ?? 0) + ORG_GAP_Y;
  }
  for (const item of placed) item.y = yAt.get(item.depth) ?? 0;

  const at = new Map(placed.map((item) => [item.slug, item]));
  const edges: OrgEdge[] = [];
  if (coequal) {
    const boxes = roots.map((root) => at.get(root.slug)).filter((box): box is OrgPlace & { depth: number } => Boolean(box));
    if (boxes.length > 1) {
      const busY = 14;
      const left = Math.min(...boxes.map((box) => box.x + box.w / 2));
      const right = Math.max(...boxes.map((box) => box.x + box.w / 2));
      edges.push({ x1: left, y1: busY, x2: right, y2: busY });
      for (const box of boxes) {
        const cx = box.x + box.w / 2;
        edges.push({ x1: cx, y1: busY, x2: cx, y2: box.y });
      }
    }
  }
  for (const [parentSlug, kids] of children) {
    const parentBox = at.get(parentSlug);
    const kidBoxes = kids.map((kid) => at.get(kid.slug)).filter((box): box is OrgPlace & { depth: number } => Boolean(box));
    if (!parentBox || !kidBoxes.length) continue;
    const busY = parentBox.y + parentBox.h + Math.round((kidBoxes[0]!.y - (parentBox.y + parentBox.h)) / 2);
    const pcx = parentBox.x + parentBox.w / 2;
    edges.push({ x1: pcx, y1: parentBox.y + parentBox.h, x2: pcx, y2: busY });
    const left = Math.min(...kidBoxes.map((box) => box.x + box.w / 2));
    const right = Math.max(...kidBoxes.map((box) => box.x + box.w / 2));
    if (Math.abs(right - left) > 0.5) edges.push({ x1: left, y1: busY, x2: right, y2: busY });
    for (const box of kidBoxes) {
      const cx = box.x + box.w / 2;
      edges.push({ x1: cx, y1: busY, x2: cx, y2: box.y });
    }
  }

  const width = placed.length ? Math.max(...placed.map((item) => item.x + item.w)) : 0;
  const height = placed.length ? Math.max(...placed.map((item) => item.y + item.h)) : 0;
  return { width, height, nodes: placed.map(({ slug, x, y: top, w, h }) => ({ slug, x, y: top, w, h })), edges };
}

/** Scale that fits the chart on the pane without enlarging it past 1:1. */
export function fitScale(worldW: number, worldH: number, viewW: number, viewH: number): number {
  if (worldW <= 0 || worldH <= 0 || viewW <= 0 || viewH <= 0) return 1;
  const pad = 32;
  const sx = (viewW - pad) / worldW;
  const sy = (viewH - pad) / worldH;
  return Math.min(1, Math.max(0.2, Math.min(sx, sy)));
}

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(1.75, Math.max(0.25, scale));
}

export function panToBox(viewW: number, viewH: number, scale: number, box: { x: number; y: number; w: number; h: number }): { x: number; y: number } {
  return {
    x: viewW / 2 - (box.x + box.w / 2) * scale,
    y: viewH / 2 - (box.y + box.h / 2) * scale,
  };
}

function xml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function orgChartOps(
  nodes: readonly OrgNode[],
  layout: OrgLayout,
  query: string,
  colors: OrgColors,
  expanded: ReadonlySet<string>,
): DrawOp[] {
  const by = new Map(nodes.map((node) => [node.slug, node]));
  const ops: DrawOp[] = [{ kind: "rect", x: -24, y: -24, w: layout.width + 48, h: layout.height + 48, fill: colors.bg, stroke: colors.bg, dash: false }];
  for (const edge of layout.edges) ops.push({ kind: "line", x1: edge.x1, y1: edge.y1, x2: edge.x2, y2: edge.y2, stroke: colors.line });
  for (const place of layout.nodes) {
    const node = by.get(place.slug);
    if (!node) continue;
    const match = node.people.some((person) => personMatches(person.name, query));
    ops.push({
      kind: "rect",
      x: place.x,
      y: place.y,
      w: place.w,
      h: place.h,
      fill: colors.card,
      stroke: colors.border,
      dash: node.empty,
    });
    ops.push({ kind: "text", x: place.x + 12, y: place.y + 22, text: node.label, fill: colors.fg, size: 14, weight: 600 });
    ops.push({
      kind: "text",
      x: place.x + 12,
      y: place.y + 40,
      text: node.caption ?? `Rank ${node.level}`,
      fill: colors.muted,
      size: 11,
      weight: 500,
    });
    if (node.empty) {
      ops.push({ kind: "text", x: place.x + 12, y: place.y + HEAD + 18, text: "Empty", fill: colors.muted, size: 12, weight: 600 });
      continue;
    }
    const shown = orgPeopleShown(node.people.length, expanded.has(node.slug));
    const group = node.kind === "group";
    node.people.slice(0, shown).forEach((person, index) => {
      const col = group ? index % 2 : 0;
      const rowIndex = group ? Math.floor(index / 2) : index;
      const origin = place.x + col * (place.w / 2);
      const top = place.y + HEAD + rowIndex * ROW;
      const hit = personMatches(person.name, query);
      ops.push({ kind: "circle", x: origin + 24, y: top + 16, r: 10, fill: colors.bg, stroke: colors.border });
      ops.push({ kind: "text", x: origin + 24, y: top + 19, text: person.initials, fill: colors.fg, size: 9, weight: 600 });
      ops.push({ kind: "text", x: origin + 42, y: top + 14, text: person.name, fill: colors.fg, size: 12, weight: hit ? 700 : 500 });
      const note = [person.office, person.alsoIn.length ? `also in ${person.alsoIn.join(", ")}` : "", hit ? "Match" : ""]
        .filter(Boolean)
        .join(" · ");
      if (note && !group) ops.push({ kind: "text", x: origin + 42, y: top + 28, text: note, fill: colors.muted, size: 10, weight: hit ? 700 : 400 });
    });
    if (shown < node.people.length) {
      ops.push({
        kind: "text",
        x: place.x + 12,
        y: place.y + HEAD + shown * ROW + 14,
        text: `${node.people.length - shown} more`,
        fill: colors.fg,
        size: 11,
        weight: 600,
      });
    }
    if (match) {
      ops.push({ kind: "text", x: place.x + place.w - 52, y: place.y + 22, text: "Match", fill: colors.fg, size: 11, weight: 700 });
    }
  }
  return ops;
}

export function orgChartSvg(nodes: readonly OrgNode[], layout: OrgLayout, query: string, colors: OrgColors, expanded: ReadonlySet<string>): string {
  const width = Math.max(layout.width + 48, 1);
  const height = Math.max(layout.height + 48, 1);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="-24 -24 ${width} ${height}">`,
    `<rect x="-24" y="-24" width="${width}" height="${height}" fill="${xml(colors.bg)}"/>`,
  ];
  for (const op of orgChartOps(nodes, layout, query, colors, expanded)) {
    if (op.kind === "line") {
      parts.push(`<line x1="${op.x1}" y1="${op.y1}" x2="${op.x2}" y2="${op.y2}" stroke="${xml(op.stroke)}" stroke-width="2"/>`);
    } else if (op.kind === "rect" && (op.x !== -24 || op.y !== -24)) {
      parts.push(
        `<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" rx="8" fill="${xml(op.fill)}" stroke="${xml(op.stroke)}" stroke-width="2"${op.dash ? ' stroke-dasharray="6 4"' : ""}/>`,
      );
    } else if (op.kind === "circle") {
      parts.push(`<circle cx="${op.x}" cy="${op.y}" r="${op.r}" fill="${xml(op.fill)}" stroke="${xml(op.stroke)}"/>`);
    } else if (op.kind === "text") {
      parts.push(
        `<text x="${op.x}" y="${op.y}" fill="${xml(op.fill)}" font-family="IBM Plex Sans, sans-serif" font-size="${op.size}" font-weight="${op.weight}" text-anchor="${op.size <= 9 ? "middle" : "start"}">${xml(op.text)}</text>`,
      );
    }
  }
  parts.push("</svg>");
  return parts.join("");
}
