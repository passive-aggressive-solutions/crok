import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { menuPointFromButton, menuRowHandlers, type MenuPoint } from "@/components/ui/context-menu";
import { applyTreeKey, filterFolderTree, toggleClosed, treeRowKey, type Branch } from "@/lib/ui/tree";

/**
 * Folders expand and collapse. Leaves use renderLeaf for their columns.
 * Arrow keys move. Right opens a folder, left closes it.
 * A filter query hides leaves that do not match and drops folders that become empty.
 * Pass onFolderMenu and onLeafMenu to get a right-click, the context-menu key, Shift+F10, and a … button.
 */
export function Tree<T>({
  label,
  roots,
  loose,
  leafId,
  leafLabel,
  renderLeaf,
  empty = "Nothing to show.",
  testId,
  folderMoreTestId,
  leafMoreTestId,
  query = "",
  leafText,
  onActivateLeaf,
  onFolderMenu,
  onLeafMenu,
}: {
  label: string;
  roots: readonly Branch<T>[];
  loose: readonly T[];
  leafId: (leaf: T) => string;
  leafLabel: (leaf: T) => string;
  renderLeaf: (leaf: T) => ReactNode;
  empty?: string;
  testId?: string;
  folderMoreTestId?: string;
  leafMoreTestId?: string;
  query?: string;
  leafText?: (leaf: T) => string;
  onActivateLeaf?: (leaf: T) => void;
  onFolderMenu?: (point: MenuPoint, branch: Branch<T>) => void;
  onLeafMenu?: (point: MenuPoint, leaf: T) => void;
}) {
  const shown = useMemo(
    () => filterFolderTree({ roots, loose }, { query, leafText: leafText ?? (() => "") }),
    [roots, loose, query, leafText],
  );
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const leaves = useMemo(() => {
    const map = new Map<string, T>();
    const walk = (branch: Branch<T>) => {
      for (const child of branch.folders) walk(child);
      for (const leaf of branch.leaves) map.set(leafId(leaf), leaf);
    };
    for (const branch of shown.roots) walk(branch);
    for (const leaf of shown.loose) map.set(leafId(leaf), leaf);
    return map;
  }, [shown, leafId]);

  useEffect(() => {
    if (!focusKey || !rootRef.current) return;
    const node = rootRef.current.querySelector<HTMLElement>(`[data-tree-key="${CSS.escape(focusKey)}"]`);
    if (node && document.activeElement !== node) node.focus();
  }, [focusKey, closed, shown]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("button, a, input, select, textarea") && (event.key === "Enter" || event.key === " ")) {
      return;
    }
    const result = applyTreeKey({
      key: event.key,
      roots: shown.roots,
      loose: shown.loose,
      closed,
      focusKey,
      leafId,
    });
    if (!result) return;
    event.preventDefault();
    setClosed(result.closed);
    setFocusKey(result.focusKey);
    if (result.activateId) {
      const leaf = leaves.get(result.activateId);
      if (leaf) onActivateLeaf?.(leaf);
    }
  }

  return (
    <div
      ref={rootRef}
      role="tree"
      aria-label={label}
      data-testid={testId}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="flex w-full flex-col gap-1 outline-none focus-visible:ring-1 focus-visible:ring-border"
    >
      {shown.roots.map((branch) => (
        <FolderRows
          key={branch.id}
          branch={branch}
          depth={0}
          closed={closed}
          focusKey={focusKey}
          leafId={leafId}
          leafLabel={leafLabel}
          renderLeaf={renderLeaf}
          folderMoreTestId={folderMoreTestId}
          leafMoreTestId={leafMoreTestId}
          onToggle={(id) => {
            setClosed((prev) => toggleClosed(prev, id));
            setFocusKey(treeRowKey("folder", id));
          }}
          onFocus={setFocusKey}
          onFolderMenu={onFolderMenu}
          onLeafMenu={onLeafMenu}
        />
      ))}
      {shown.loose.map((leaf) => (
        <LeafRow
          key={leafId(leaf)}
          leaf={leaf}
          depth={0}
          focusKey={focusKey}
          leafId={leafId}
          leafLabel={leafLabel}
          renderLeaf={renderLeaf}
          moreTestId={leafMoreTestId}
          onFocus={setFocusKey}
          onMenu={onLeafMenu}
        />
      ))}
      {shown.roots.length === 0 && shown.loose.length === 0 ? <p className="text-sm text-muted">{empty}</p> : null}
    </div>
  );
}

function FolderRows<T>({
  branch,
  depth,
  closed,
  focusKey,
  leafId,
  leafLabel,
  renderLeaf,
  folderMoreTestId,
  leafMoreTestId,
  onToggle,
  onFocus,
  onFolderMenu,
  onLeafMenu,
}: {
  branch: Branch<T>;
  depth: number;
  closed: ReadonlySet<string>;
  focusKey: string | null;
  leafId: (leaf: T) => string;
  leafLabel: (leaf: T) => string;
  renderLeaf: (leaf: T) => ReactNode;
  folderMoreTestId?: string;
  leafMoreTestId?: string;
  onToggle: (id: string) => void;
  onFocus: (key: string) => void;
  onFolderMenu?: (point: MenuPoint, branch: Branch<T>) => void;
  onLeafMenu?: (point: MenuPoint, leaf: T) => void;
}) {
  const open = !closed.has(branch.id);
  const key = treeRowKey("folder", branch.id);
  const menu = onFolderMenu ? menuRowHandlers((point) => onFolderMenu(point, branch)) : {};
  return (
    <div className="flex flex-col gap-1">
      <div
        role="treeitem"
        aria-expanded={open}
        aria-label={branch.name}
        className="flex w-full items-center gap-1 outline-none"
        style={{ paddingLeft: depth * 16 }}
        data-tree-key={key}
        tabIndex={focusKey === key ? 0 : -1}
        onFocus={() => onFocus(key)}
        {...menu}
      >
        <button
          type="button"
          className="h-8 w-8 text-sm text-muted"
          aria-label={open ? `Collapse ${branch.name}` : `Expand ${branch.name}`}
          onClick={() => onToggle(branch.id)}
        >
          {open ? "▾" : "▸"}
        </button>
        <span className="text-sm font-medium">{branch.name}</span>
        {onFolderMenu ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-haspopup="menu"
            aria-label={`More for ${branch.name}`}
            data-testid={folderMoreTestId}
            onClick={(event) => onFolderMenu(menuPointFromButton(event), branch)}
          >
            …
          </Button>
        ) : null}
      </div>
      {open ? (
        <div role="group">
          {branch.folders.map((child) => (
            <FolderRows
              key={child.id}
              branch={child}
              depth={depth + 1}
              closed={closed}
              focusKey={focusKey}
              leafId={leafId}
              leafLabel={leafLabel}
              renderLeaf={renderLeaf}
              folderMoreTestId={folderMoreTestId}
              leafMoreTestId={leafMoreTestId}
              onToggle={onToggle}
              onFocus={onFocus}
              onFolderMenu={onFolderMenu}
              onLeafMenu={onLeafMenu}
            />
          ))}
          {branch.leaves.map((leaf) => (
            <LeafRow
              key={leafId(leaf)}
              leaf={leaf}
              depth={depth + 1}
              focusKey={focusKey}
              leafId={leafId}
              leafLabel={leafLabel}
              renderLeaf={renderLeaf}
              moreTestId={leafMoreTestId}
              onFocus={onFocus}
              onMenu={onLeafMenu}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LeafRow<T>({
  leaf,
  depth,
  focusKey,
  leafId,
  leafLabel,
  renderLeaf,
  moreTestId,
  onFocus,
  onMenu,
}: {
  leaf: T;
  depth: number;
  focusKey: string | null;
  leafId: (leaf: T) => string;
  leafLabel: (leaf: T) => string;
  renderLeaf: (leaf: T) => ReactNode;
  moreTestId?: string;
  onFocus: (key: string) => void;
  onMenu?: (point: MenuPoint, leaf: T) => void;
}) {
  const id = leafId(leaf);
  const key = treeRowKey("leaf", id);
  const label = leafLabel(leaf);
  const menu = onMenu ? menuRowHandlers((point) => onMenu(point, leaf)) : {};
  return (
    <div
      role="treeitem"
      aria-label={label}
      data-tree-key={key}
      tabIndex={focusKey === key ? 0 : -1}
      onFocus={() => onFocus(key)}
      className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-border px-2 py-1 text-sm outline-none"
      style={{ marginLeft: depth * 16 }}
      {...menu}
    >
      {renderLeaf(leaf)}
      {onMenu ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-haspopup="menu"
          aria-label={`More for ${label}`}
          data-testid={moreTestId}
          onClick={(event) => onMenu(menuPointFromButton(event), leaf)}
        >
          …
        </Button>
      ) : null}
    </div>
  );
}
