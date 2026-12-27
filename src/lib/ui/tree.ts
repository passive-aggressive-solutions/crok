export type FolderRef = { id: string; parentId: string | null; name: string };

export type Branch<T> = {
  id: string;
  name: string;
  folders: Branch<T>[];
  leaves: T[];
};

/**
 * Group items under folders. Items whose folder is missing stay loose.
 * Empty folders stay unless keepEmpty is false.
 */
export function buildFolderTree<T>(
  folders: readonly FolderRef[],
  items: readonly T[],
  opts: {
    folderId: (item: T) => string | null;
    compareLeaf?: (a: T, b: T) => number;
    keepEmpty?: boolean;
  },
): { roots: Branch<T>[]; loose: T[] } {
  const nodes = new Map<string, Branch<T>>();
  for (const folder of folders) {
    if (!nodes.has(folder.id)) nodes.set(folder.id, { id: folder.id, name: folder.name, folders: [], leaves: [] });
  }
  const loose: T[] = [];
  for (const item of items) {
    const folder = opts.folderId(item);
    const node = folder ? nodes.get(folder) : undefined;
    if (node) node.leaves.push(item);
    else loose.push(item);
  }
  const roots: Branch<T>[] = [];
  for (const folder of folders) {
    const node = nodes.get(folder.id);
    if (!node) continue;
    const parent = folder.parentId ? nodes.get(folder.parentId) : undefined;
    if (parent && parent.id !== node.id) parent.folders.push(node);
    else roots.push(node);
  }
  const compare = opts.compareLeaf ?? (() => 0);
  const sortLeaves = (rows: T[]) => rows.sort(compare);
  const sortBranch = (branch: Branch<T>) => {
    branch.folders.sort((a, b) => a.name.localeCompare(b.name));
    sortLeaves(branch.leaves);
    branch.folders.forEach(sortBranch);
  };
  roots.sort((a, b) => a.name.localeCompare(b.name));
  roots.forEach(sortBranch);
  sortLeaves(loose);
  if (opts.keepEmpty === false) {
    const keep = (branch: Branch<T>): boolean => {
      branch.folders = branch.folders.filter(keep);
      return branch.folders.length > 0 || branch.leaves.length > 0;
    };
    return { roots: roots.filter(keep), loose };
  }
  return { roots, loose };
}

function cloneBranch<T>(branch: Branch<T>): Branch<T> {
  return {
    id: branch.id,
    name: branch.name,
    folders: branch.folders.map(cloneBranch),
    leaves: [...branch.leaves],
  };
}

/** Keep folders and leaves whose text contains the query. An empty query keeps every folder. */
export function filterFolderTree<T>(
  tree: { roots: readonly Branch<T>[]; loose: readonly T[] },
  opts: { query: string; leafText: (leaf: T) => string },
): { roots: Branch<T>[]; loose: T[] } {
  const query = opts.query.trim().toLowerCase();
  if (!query) {
    return { roots: tree.roots.map(cloneBranch), loose: [...tree.loose] };
  }
  const leafOk = (leaf: T) => opts.leafText(leaf).toLowerCase().includes(query);
  const keep = (branch: Branch<T>): Branch<T> | null => {
    const folders = branch.folders.map(keep).filter((row): row is Branch<T> => row != null);
    const nameOk = branch.name.toLowerCase().includes(query);
    const leaves = nameOk ? [...branch.leaves] : branch.leaves.filter(leafOk);
    if (!nameOk && folders.length === 0 && leaves.length === 0) return null;
    return { id: branch.id, name: branch.name, folders, leaves };
  };
  return {
    roots: tree.roots.map(keep).filter((row): row is Branch<T> => row != null),
    loose: tree.loose.filter(leafOk),
  };
}

export function toggleClosed(closed: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(closed);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export type VisibleTreeRow = {
  key: string;
  kind: "folder" | "leaf";
  id: string;
  parentKey: string | null;
};

export function treeRowKey(kind: "folder" | "leaf", id: string): string {
  return `${kind}:${id}`;
}

export function visibleTreeRows<T>(
  roots: readonly Branch<T>[],
  loose: readonly T[],
  closed: ReadonlySet<string>,
  leafId: (leaf: T) => string,
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];
  const walk = (branch: Branch<T>, parentKey: string | null) => {
    const key = treeRowKey("folder", branch.id);
    rows.push({ key, kind: "folder", id: branch.id, parentKey });
    if (closed.has(branch.id)) return;
    for (const child of branch.folders) walk(child, key);
    for (const leaf of branch.leaves) {
      rows.push({ key: treeRowKey("leaf", leafId(leaf)), kind: "leaf", id: leafId(leaf), parentKey: key });
    }
  };
  for (const branch of roots) walk(branch, null);
  for (const leaf of loose) rows.push({ key: treeRowKey("leaf", leafId(leaf)), kind: "leaf", id: leafId(leaf), parentKey: null });
  return rows;
}

const TREE_KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "Enter"]);

/** Arrow keys move. Right expands a closed folder, then moves into it. Left collapses, then moves to the parent. */
export function applyTreeKey<T>(input: {
  key: string;
  roots: readonly Branch<T>[];
  loose: readonly T[];
  closed: ReadonlySet<string>;
  focusKey: string | null;
  leafId: (leaf: T) => string;
}): { closed: Set<string>; focusKey: string | null; activateId: string | null } | null {
  if (!TREE_KEYS.has(input.key)) return null;
  const rows = visibleTreeRows(input.roots, input.loose, input.closed, input.leafId);
  const closed = new Set(input.closed);
  let focusKey = input.focusKey;
  let activateId: string | null = null;
  const index = rows.findIndex((row) => row.key === focusKey);
  const current = index >= 0 ? rows[index] : null;
  if (input.key === "ArrowDown") {
    const next = index < 0 ? 0 : Math.min(rows.length - 1, index + 1);
    focusKey = rows[next]?.key ?? focusKey;
  } else if (input.key === "ArrowUp") {
    const next = index <= 0 ? 0 : index - 1;
    focusKey = rows[next]?.key ?? focusKey;
  } else if (input.key === "Home") {
    focusKey = rows[0]?.key ?? null;
  } else if (input.key === "End") {
    focusKey = rows.at(-1)?.key ?? null;
  } else if (input.key === "ArrowRight" && current?.kind === "folder") {
    if (closed.has(current.id)) closed.delete(current.id);
    else {
      const next = rows[index + 1];
      if (next && next.parentKey === current.key) focusKey = next.key;
    }
  } else if (input.key === "ArrowLeft" && current) {
    if (current.kind === "folder" && !closed.has(current.id)) closed.add(current.id);
    else if (current.parentKey) focusKey = current.parentKey;
  } else if (input.key === "Enter" && current) {
    if (current.kind === "leaf") activateId = current.id;
    else if (closed.has(current.id)) closed.delete(current.id);
    else closed.add(current.id);
  }
  return { closed, focusKey, activateId };
}
