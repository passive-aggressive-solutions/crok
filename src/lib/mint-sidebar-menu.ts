/**
 * Rows for the Mint start menu, built from the Classic sidebar's own list
 * (`sidebarMenuGroups`) and its sub-pages (`pagesByModule`).
 */
import {
  applicationPages,
  navPageHref,
  sidebarMenuGroups,
  sidebarModuleLabel,
  type HeaderModule,
  type NavPage,
} from "./nav-rail.ts";

export type MintSidebarRow = {
  key: string;
  kind: "module" | "page";
  id: string;
  label: string;
  /** Breadcrumb for search results ("Estimate > Material"). */
  searchLabel: string;
  path: string;
  moduleId: string;
  mod?: HeaderModule;
  page?: NavPage;
  pages: NavPage[];
  /** Divider above this row (start of a sidebar group, or above Me). */
  dividerBefore: boolean;
};

function modulePath(mod: HeaderModule): string {
  if (!mod.to) return "";
  const params = new URLSearchParams();
  if (mod.search) for (const [key, value] of Object.entries(mod.search)) params.set(key, value);
  const query = params.toString();
  return query ? `${mod.to}?${query}` : mod.to;
}

/** Rows of the Classic sidebar, in its order, with Me last. */
export function mintSidebarRows(input: {
  modules: readonly HeaderModule[];
  pins: readonly string[];
  activeId: string | null;
  pagesByModule: Record<string, NavPage[]>;
}): MintSidebarRow[] {
  const { groups, me, lookup: byId } = sidebarMenuGroups(
    input.modules,
    input.pins,
    input.activeId,
    input.pagesByModule.apps ?? [],
  );
  const rows: MintSidebarRow[] = [];
  groups.forEach((group, groupIndex) => {
    let first = true;
    for (const entry of group.items) {
      const mod = byId.get(entry.id);
      if (!mod) continue;
      rows.push({
        key: `mod:${mod.id}`,
        kind: "module",
        id: mod.id,
        label: sidebarModuleLabel(mod),
        searchLabel: sidebarModuleLabel(mod),
        path: modulePath(mod),
        moduleId: mod.id,
        mod,
        page: mod.page,
        // Applications lists the allowed apps in the owner's order, with their click flags.
        pages: mod.id === "apps" ? applicationPages(input.pagesByModule.apps ?? []) : (input.pagesByModule[mod.id] ?? []),
        dividerBefore: groupIndex > 0 && first,
      });
      first = false;
    }
  });
  if (me) {
    rows.push({
      key: "mod:me",
      kind: "module",
      id: "me",
      label: "Me",
      searchLabel: "Me",
      path: "/me",
      moduleId: "me",
      mod: me,
      pages: input.pagesByModule.me ?? [],
      dividerBefore: rows.length > 0,
    });
  }
  return rows;
}

/** The list as drawn: modules, plus the sub-pages of each expanded module. */
export function mintSidebarVisibleRows(
  base: readonly MintSidebarRow[],
  query: string,
  expanded: ReadonlySet<string>,
): MintSidebarRow[] {
  if (query.trim()) return mintSidebarSearch(base, query);
  const out: MintSidebarRow[] = [];
  for (const row of base) {
    out.push(row);
    if (expanded.has(row.moduleId)) for (const page of row.pages) out.push(pageRow(row, page));
  }
  return out;
}

function pageRow(parent: MintSidebarRow, page: NavPage): MintSidebarRow {
  return {
    key: `page:${parent.moduleId}:${page.id}`,
    kind: "page",
    id: page.id,
    label: page.label,
    searchLabel: `${parent.label} > ${page.label}`,
    path: navPageHref(page),
    moduleId: parent.moduleId,
    page,
    pages: [],
    dividerBefore: false,
  };
}

/** Search: modules and sub-pages whose name (or parent name) contains the text. */
export function mintSidebarSearch(rows: readonly MintSidebarRow[], query: string): MintSidebarRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: MintSidebarRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const moduleHit = row.label.toLowerCase().includes(q);
    if (moduleHit) {
      out.push({ ...row, dividerBefore: false });
      seen.add(row.path);
    }
    for (const page of row.pages) {
      const child = pageRow(row, page);
      if (seen.has(child.path)) continue;
      if (moduleHit || child.searchLabel.toLowerCase().includes(q) || child.path.toLowerCase().includes(q)) {
        out.push(child);
        seen.add(child.path);
      }
    }
  }
  return out;
}


/** Hover delay before a Mint pop-out opens or closes, so diagonal mouse moves do not close it. */
export const MINT_FLYOUT_DELAY_MS = 150;

/** Below this width the Mint menu keeps inline expansion (no room for a pop-out beside it). */
export const MINT_FLYOUT_MIN_WIDTH = 640;

export const MINT_FLYOUT_WIDTH = 224;

/**
 * Where the pop-out goes: to the right of the start menu, its top level with the
 * parent row. If there is no room on the right, it flips to the left. Vertically
 * it stays inside the viewport (above the Mint taskbar).
 */
export function mintFlyoutBox(input: {
  menuLeft: number;
  menuRight: number;
  rowTop: number;
  panelWidth: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Space kept clear at the bottom (the Mint taskbar). */
  bottomInset?: number;
  gap?: number;
  margin?: number;
}): { left: number; top: number; side: "right" | "left"; maxHeight: number } {
  const gap = input.gap ?? 4;
  const margin = input.margin ?? 8;
  const bottom = input.viewportHeight - (input.bottomInset ?? 0) - margin;
  const maxHeight = Math.max(80, bottom - margin);
  let side: "right" | "left" = "right";
  let left = input.menuRight + gap;
  if (left + input.panelWidth > input.viewportWidth - margin) {
    const flipped = input.menuLeft - gap - input.panelWidth;
    if (flipped >= margin) {
      side = "left";
      left = flipped;
    } else {
      left = Math.max(margin, input.viewportWidth - margin - input.panelWidth);
    }
  }
  const used = Math.min(input.panelHeight || maxHeight, maxHeight);
  let top = input.rowTop;
  if (top + used > bottom) top = bottom - used;
  if (top < margin) top = margin;
  return { left, top, side, maxHeight };
}
