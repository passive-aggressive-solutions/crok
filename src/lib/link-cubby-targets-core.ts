/**
 * Link Cubby shortcut targets.
 *
 * A shortcut points at a record or a screen. It is a pointer and grants
 * nothing. Every load, count, and open asks the server again whether the
 * person can open it, with the same rule the record's own page uses.
 *
 * Lost access is a word, not a color: "No access" or "Removed". Nothing the
 * person may not see (a title, an address) is sent for such a shortcut.
 */
import type { StoredDrawer, StoredItem } from "./link-cubby-core.ts";

export type ItemAccess = "open" | "no_access" | "gone";
export type TargetType = "estimate" | "proposal" | "page";

export const TARGET_LABEL: Record<TargetType, string> = {
  estimate: "Estimate",
  proposal: "Proposal",
  page: "Page",
};

export const ACCESS_LABEL: Record<Exclude<ItemAccess, "open">, string> = {
  no_access: "No access",
  gone: "Removed",
};

export const ACCESS_TOAST: Record<Exclude<ItemAccess, "open">, string> = {
  no_access: "No access.",
  gone: "That record is not available.",
};

export type ItemTarget = { type: TargetType; id: string };

function splitPath(url: string): { pathname: string; search: string } | null {
  if (!url.startsWith("/") || url.startsWith("//")) return null;
  const cut = url.search(/[?#]/);
  const pathname = cut < 0 ? url : url.slice(0, cut);
  const rest = cut < 0 ? "" : url.slice(cut);
  const hash = rest.indexOf("#");
  const search = (hash < 0 ? rest : rest.slice(0, hash)).replace(/^\?/, "");
  return { pathname, search };
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part).trim();
  } catch {
    return part.trim();
  }
}

/**
 * What an address points at. Estimates and proposals are named by their
 * reference. Any other app path is a screen. Web and mail addresses are not
 * targets, so they are never access-checked.
 */
export function classifyUrl(url: string): ItemTarget | null {
  const parts = splitPath(url);
  if (!parts) return null;
  const est = /^\/jobs\/([^/]+)$/.exec(parts.pathname);
  if (est) {
    const id = decoded(est[1]);
    return id ? { type: "estimate", id } : null;
  }
  const prop = /^\/print\/([^/]+)$/.exec(parts.pathname);
  if (prop) {
    const id = decoded(prop[1]);
    return id ? { type: "proposal", id } : null;
  }
  return { type: "page", id: parts.search ? `${parts.pathname}?${parts.search}` : parts.pathname };
}

export function pageParts(id: string): { pathname: string; search: string } {
  const cut = id.indexOf("?");
  return cut < 0 ? { pathname: id, search: "" } : { pathname: id.slice(0, cut), search: id.slice(cut + 1) };
}

export type TargetDeps = {
  /** Live estimate titles for refs this person may open. A ref that is absent was not found for them. */
  estimateTitles(refs: string[]): Promise<Map<string, string>>;
  /** True when the person may see an estimate at all. False answers "No access" for a miss. */
  canSeeEstimates(): boolean;
  /** Screen rule from screens.ts. null when the path is not a known screen. */
  pageAllowed(pathname: string, search: string): boolean | null;
};

export type ResolvedItem = { access: ItemAccess; title?: string };

/** Resolve every in-app item once. Items without a target (web, mail) are not in the result. */
export async function resolveItems(items: StoredItem[], deps: TargetDeps): Promise<Map<string, ResolvedItem>> {
  const out = new Map<string, ResolvedItem>();
  const targets = new Map<string, ItemTarget>();
  const refs = new Set<string>();
  for (const item of items) {
    const target = classifyUrl(item.url);
    if (!target) continue;
    targets.set(item.id, target);
    if (target.type === "estimate" || target.type === "proposal") refs.add(target.id);
  }
  const titles = refs.size ? await deps.estimateTitles([...refs]) : new Map<string, string>();
  for (const [itemId, target] of targets) {
    if (target.type === "page") {
      const { pathname, search } = pageParts(target.id);
      out.set(itemId, { access: deps.pageAllowed(pathname, search) === false ? "no_access" : "open" });
      continue;
    }
    const title = titles.get(target.id);
    if (title) {
      out.set(itemId, { access: "open", title: target.type === "proposal" ? `Proposal ${title}` : title });
    } else {
      out.set(itemId, { access: deps.canSeeEstimates() ? "gone" : "no_access" });
    }
  }
  return out;
}

/** Marker row for a shortcut the person can no longer open. Carries no title and no address. */
export function redactItem(item: StoredItem, access: Exclude<ItemAccess, "open">): StoredItem {
  return { ...item, title: ACCESS_LABEL[access], url: "/", access, redacted: true };
}

export function applyResolution(item: StoredItem, found: ResolvedItem | undefined): StoredItem {
  if (!found) {
    const { access: _a, redacted: _r, ...plain } = item;
    return plain;
  }
  if (found.access === "open") {
    const { redacted: _r, ...rest } = item;
    return { ...rest, access: "open", title: (found.title ?? item.title).slice(0, 120) };
  }
  return redactItem(item, found.access);
}

export function resolveDrawers(drawers: StoredDrawer[], found: Map<string, ResolvedItem>): StoredDrawer[] {
  return drawers.map((d) => ({ ...d, items: d.items.map((i) => applyResolution(i, found.get(i.id))) }));
}

/** Items the person can open. Web links and mail addresses count. */
export function openCount(items: { access?: ItemAccess }[]): number {
  return items.filter((i) => i.access == null || i.access === "open").length;
}

export function isLocked(item: { access?: ItemAccess }): item is { access: "no_access" | "gone" } {
  return item.access === "no_access" || item.access === "gone";
}

/**
 * A save from the client carries redacted rows back. They hold no real title
 * or address, so swap in what is stored. A row with no stored match was
 * removed elsewhere and is dropped. Never trust the client for those fields.
 */
export function restoreRedacted(input: unknown, current: StoredDrawer[]): unknown {
  if (!Array.isArray(input)) return input;
  const stored = new Map<string, StoredItem>();
  for (const d of current) for (const i of d.items) stored.set(i.id, i);
  return input.map((raw) => {
    if (!raw || typeof raw !== "object") return raw;
    const drawer = raw as Record<string, unknown>;
    if (!Array.isArray(drawer.items)) return raw;
    const items = drawer.items.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [entry];
      const row = entry as Record<string, unknown>;
      if (row.redacted !== true) return [entry];
      const id = typeof row.id === "string" ? row.id : "";
      const real = stored.get(id);
      if (!real) return [];
      const back: Record<string, unknown> = { id: real.id, title: real.title, url: real.url, type: real.type, addedAt: real.addedAt };
      if (real.kind) back.kind = real.kind;
      if (real.panes) {
        back.panes = real.panes;
        back.pins = real.pins;
      }
      return [back];
    });
    return { ...drawer, items };
  });
}

/**
 * Fold a fresh server answer into the drawers on screen. Only the access
 * fields (and the title and address of a locked or newly unlocked row) change,
 * so edits made since the load are kept.
 */
export function mergeResolution(local: StoredDrawer[], fresh: StoredDrawer[]): StoredDrawer[] {
  const byId = new Map<string, StoredItem>();
  for (const d of fresh) for (const i of d.items) byId.set(i.id, i);
  return local.map((d) => ({
    ...d,
    items: d.items.map((i) => {
      const next = byId.get(i.id);
      if (!next) return i;
      if (next.redacted) return { ...i, title: next.title, url: next.url, access: next.access, redacted: true };
      const { redacted: _r, ...rest } = i;
      const revived = i.redacted ? { title: next.title, url: next.url } : {};
      if (next.access == null) {
        const { access: _a, ...plain } = rest;
        return { ...plain, ...revived };
      }
      return { ...rest, ...revived, access: next.access, ...(next.title && next.access === "open" ? { title: next.title } : {}) };
    }),
  }));
}

/** When the access check itself fails, show no in-app shortcut as openable. */
export function redactAllTargets(drawers: StoredDrawer[]): StoredDrawer[] {
  return drawers.map((d) => ({
    ...d,
    items: d.items.map((i) => (classifyUrl(i.url) ? redactItem(i, "no_access") : i)),
  }));
}
