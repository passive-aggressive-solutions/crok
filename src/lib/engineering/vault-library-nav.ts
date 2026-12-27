import type { HistoryState } from "@tanstack/history";

/**
 * Vault library location: folder path and expanded tree nodes live in the
 * /engineering search string, and the list/tree scroll is remembered per
 * folder URL so Back can put the operator back where they were.
 */

declare module "@tanstack/history" {
  interface HistoryState {
    vaultLibraryBack?: "vault-library";
  }
}

export type VaultFolderRef = { id: string; parentId: string | null };

export type VaultScrollPoint = { list: number; tree: number };

export type VaultScrollStore = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

/** History state on an item the operator opened from the library list. */
export const VAULT_LIBRARY_BACK = "vault-library";

const ID_RE = /^[1-9]\d{0,18}$/;
const MAX_IDS = 40;
const MAX_SCROLL = 5_000_000;

export function vaultId(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) {
    const text = String(raw);
    return ID_RE.test(text) ? text : null;
  }
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return ID_RE.test(value) ? value : null;
}

/** Folder ids from a search value. Order is kept. Junk and repeats are dropped. */
export function parseVaultIdList(raw: unknown): string[] {
  const parts: unknown[] = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[/,]/) : [];
  const ids: string[] = [];
  for (const part of parts) {
    const id = vaultId(part);
    if (!id || ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= MAX_IDS) break;
  }
  return ids;
}

/** Drop junk and repeats. Path order stays as given. */
export function canonVaultIds(ids: readonly string[]): string[] {
  return parseVaultIdList(ids.join(","));
}

function sortedIds(ids: readonly string[]): string[] {
  return [...new Set(canonVaultIds(ids))].sort((a, b) => {
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** Root-to-leaf ids for a folder that is still in this shop's tree. */
export function folderPathIds(folders: readonly VaultFolderRef[], folderId: string | null): string[] {
  const leaf = folderId ? vaultId(folderId) : null;
  if (!leaf) return [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  if (!byId.has(leaf)) return [];
  const chain: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = leaf;
  while (cursor && byId.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    chain.push(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  chain.reverse();
  return chain;
}

/**
 * The stored path, rewritten from the live tree when the leaf still exists.
 * A missing tail stops at the last folder that is still a child of the one before it.
 */
export function canonicalVaultPath(folders: readonly VaultFolderRef[], path: readonly string[]): string[] {
  const stored = canonVaultIds(path);
  const leaf = stored.length ? folderPathIds(folders, stored[stored.length - 1] ?? null) : [];
  if (leaf.length) return leaf;
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const out: string[] = [];
  for (const id of stored) {
    const folder = byId.get(id);
    if (!folder) break;
    const parent = out.length ? out[out.length - 1]! : null;
    if ((folder.parentId ?? null) !== parent) break;
    out.push(id);
  }
  return out;
}

/** Expanded nodes, with the open folder path included so the tree shows it. */
export function expandedForPath(path: readonly string[], extra: readonly string[] = []): string[] {
  return sortedIds([...extra, ...path]);
}

export type VaultLibraryFields = {
  folder?: string;
  expand?: string;
  file?: string;
  view?: "preview";
};

/**
 * Copy a library search and apply a folder path, expanded nodes, or open file.
 * Omitted patch fields keep the current value. Null clears that field.
 */
export function withVaultLibraryFields<T extends object>(
  current: T,
  patch: {
    path?: readonly string[] | null;
    expanded?: readonly string[] | null;
    fileId?: string | null;
    view?: "preview" | null;
  },
): T {
  const source = current as T & VaultLibraryFields;
  const path = patch.path === undefined ? parseVaultIdList(source.folder) : canonVaultIds(patch.path ?? []);
  const expanded =
    patch.expanded === undefined
      ? source.expand === undefined
        ? []
        : parseVaultIdList(source.expand)
      : canonVaultIds(patch.expanded ?? []);
  const file = patch.fileId === undefined ? vaultId(source.file) : vaultId(patch.fileId);
  const view = patch.view === undefined ? (source.view === "preview" ? "preview" : null) : patch.view;
  const next = { ...current } as T & VaultLibraryFields;
  delete next.folder;
  delete next.expand;
  delete next.file;
  delete next.view;
  if (path.length) next.folder = path.join(",");
  if (expanded.length) next.expand = sortedIds(expanded).join(",");
  if (file) next.file = file;
  if (file && view === "preview") next.view = "preview";
  return next as T;
}

/** Folder URL the list was showing. The open file is not part of the key. */
export function vaultFolderPath(input: {
  pathname?: string;
  tab?: string;
  checkout?: string;
  folder?: string;
}): string {
  const params = new URLSearchParams();
  if (input.tab) params.set("tab", input.tab);
  if (input.checkout) params.set("checkout", input.checkout);
  const folder = parseVaultIdList(input.folder).join(",");
  if (folder) params.set("folder", folder);
  const query = params.toString();
  const pathname = input.pathname?.trim() || "/engineering";
  return query ? `${pathname}?${query}` : pathname;
}

export function vaultScrollStorageKey(input: { path: string; locationKey?: string | null }): string {
  const path = input.path.trim() || "/engineering";
  const locationKey = input.locationKey?.trim();
  if (locationKey) return `crok.vault.scroll:loc:${locationKey}:path:${path}`;
  return `crok.vault.scroll:path:${path}`;
}

export function vaultScrollReadKeys(input: { path: string; locationKey?: string | null }): string[] {
  const pathKey = vaultScrollStorageKey({ path: input.path });
  const locationKey = input.locationKey?.trim();
  if (!locationKey) return [pathKey];
  return [vaultScrollStorageKey(input), pathKey];
}

function scrollOffset(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return null;
  return Math.min(Math.round(raw), MAX_SCROLL);
}

export function parseVaultScroll(raw: string | null): VaultScrollPoint | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { list?: unknown; tree?: unknown };
    const list = scrollOffset(value.list);
    const tree = scrollOffset(value.tree);
    if (list == null || tree == null) return null;
    return { list, tree };
  } catch {
    return null;
  }
}

export function readVaultScroll(
  storage: VaultScrollStore | null,
  input: { path: string; locationKey?: string | null },
): VaultScrollPoint | null {
  if (!storage) return null;
  try {
    for (const key of vaultScrollReadKeys(input)) {
      const parsed = parseVaultScroll(storage.getItem(key));
      if (parsed) return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeVaultScroll(
  storage: VaultScrollStore | null,
  input: { path: string; locationKey?: string | null },
  point: VaultScrollPoint,
): void {
  const list = scrollOffset(point.list);
  const tree = scrollOffset(point.tree);
  if (list == null || tree == null || !storage) return;
  const raw = JSON.stringify({ list, tree });
  try {
    for (const key of vaultScrollReadKeys(input)) storage.setItem(key, raw);
  } catch {
    /* private mode */
  }
}

/**
 * Scroll offset to apply once the scroller has laid out.
 * Null means the saved offset is below the top and the content has no range yet,
 * so the caller waits until the rows exist.
 */
export function vaultScrollRestore(saved: number, scrollHeight: number, clientHeight: number): number | null {
  const offset = scrollOffset(saved);
  if (offset == null) return null;
  if (!Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight) || clientHeight < 0 || scrollHeight <= 0) return null;
  const max = Math.max(0, scrollHeight - clientHeight);
  if (offset > 0 && max <= 0) return null;
  return Math.min(offset, max);
}

/**
 * One animation frame of a restore. Waiting stays true until the rows have
 * height, so a scroll jump does not land before the list exists. After two
 * frames with rows and still no overflow, the list is shorter than the pane.
 */
export function vaultScrollFrame(input: {
  saved: number;
  scrollHeight: number;
  clientHeight: number;
  rowCount: number;
  frames: number;
}): { offset: number | null; waiting: boolean } {
  const offset = vaultScrollRestore(input.saved, input.scrollHeight, input.clientHeight);
  if (offset != null) return { offset, waiting: false };
  if (input.saved > 0 && input.rowCount > 0 && input.frames >= 2) return { offset: 0, waiting: false };
  if (input.saved > 0) return { offset: null, waiting: true };
  return { offset: 0, waiting: false };
}

export function vaultLibraryBackState(prev?: unknown): HistoryState {
  const base = prev && typeof prev === "object" ? { ...(prev as HistoryState) } : {};
  return { ...base, vaultLibraryBack: VAULT_LIBRARY_BACK };
}

/** In-app Back: history when this entry was pushed from the library, otherwise the folder URL. */
export function vaultBackAction(historyState: unknown): "history" | "folder" {
  if (!historyState || typeof historyState !== "object") return "folder";
  return (historyState as { vaultLibraryBack?: unknown }).vaultLibraryBack === VAULT_LIBRARY_BACK ? "history" : "folder";
}

export function vaultLocationKey(state: unknown, locationKey?: unknown): string | null {
  if (typeof locationKey === "string" && locationKey.trim()) return locationKey.trim();
  if (!state || typeof state !== "object") return null;
  const key = (state as { key?: unknown }).key;
  return typeof key === "string" && key.trim() ? key.trim() : null;
}
