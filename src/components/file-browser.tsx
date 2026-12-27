/**
 * Folder browser shared by Job files and My Files: toolbar, path, columns,
 * folder tree, list and grid, multi-select, keyboard, and the right-click menu.
 * The caller owns the bytes (server calls, clipboard payload, trash).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  ClipboardPaste,
  Copy,
  Download,
  File as FileIcon,
  Folder,
  FolderLock,
  FolderOpen,
  FolderPlus,
  GitCompare,
  Info,
  LayoutGrid,
  List,
  Lock,
  Pencil,
  Scissors,
  Trash2,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import {
  readVaultScroll,
  vaultScrollFrame,
  writeVaultScroll,
  type VaultScrollPoint,
} from "@/lib/engineering/vault-library-nav";
import {
  applySelection,
  browserCan,
  browserStamp,
  fixedFolderBlock,
  renameLockedBlock,
  sortBrowserItems,
  type SortKey,
} from "@/lib/file-browser-core";
import type { FileLegendEntry, FileMark, FileMarkIcon, FileTone } from "@/lib/file-module";
import { BulkConfirm } from "@/components/bulk-confirm";
import { MajorStepUp } from "@/components/major-step-up";
import { PaneModal, usePaneFrame } from "@/components/ui/pane-frame";
import type { MajorAction } from "@/lib/auth/mfa-methods-core";
import { placeContextMenu } from "@/lib/ui/context-menu";
import { paneFrameAtPoint } from "@/lib/ui/pane-frame";
import { PHONE_TAPS } from "@/lib/tap";
import { cn } from "@/lib/cn";
import { LinkCubbyMenuRows } from "@/features/link-cubby/LinkCubbyMenuRows";

export type BrowserNode = {
  id: string;
  name: string;
  locked: boolean;
  parentId: string | null;
  children: BrowserNode[];
  /** A descendant is checked out by the signed-in person. */
  mine?: boolean;
  /** Rename stays. Delete does not. */
  undeletable?: boolean;
};

export type BrowserItem = {
  key: string;
  kind: "folder" | "file";
  id: string;
  name: string;
  locked: boolean;
  holdsLockedName?: string;
  type: string;
  size: number;
  sizeLabel: string;
  at: string;
  by: string;
  status: string;
  statusWarn: boolean;
  versions: number;
  childFolders: number;
  fileCount: number;
  cut: boolean;
  /** Colored status from the module adapter. Absent keeps the plain Status text. */
  statusMark?: FileMark | null;
  revMark?: FileMark | null;
  /** Superseded and other old rows. Dim text, no strikethrough. */
  dim?: boolean;
  /** Left edge for a check-out or an overdue lock. */
  rail?: FileTone | null;
  /** File-type tint. The type label still names the kind. */
  iconTone?: FileTone | null;
  undeletable?: boolean;
};

export type BrowserMenuItem = {
  label: string;
  keys?: string;
  on: boolean;
  act: () => void;
  danger?: boolean;
};

export type BrowserClip<T> = { mode: "cut" | "copy"; label: string; data: T };

const clips = new Map<string, BrowserClip<unknown> | null>();
const clipListeners = new Map<string, Set<() => void>>();

export function setBrowserClip<T>(group: string, next: BrowserClip<T> | null) {
  clips.set(group, next);
  for (const l of clipListeners.get(group) ?? []) l();
}

/** Clipboard outlives the screen, so a cut on one job can paste on another. Groups do not mix. */
export function useBrowserClip<T>(group: string): BrowserClip<T> | null {
  return useSyncExternalStore(
    (l) => {
      let set = clipListeners.get(group);
      if (!set) {
        set = new Set();
        clipListeners.set(group, set);
      }
      set.add(l);
      return () => set!.delete(l);
    },
    () => (clips.get(group) as BrowserClip<T> | null) ?? null,
    () => null,
  );
}

const explorerMenuClass = "fixed z-[90] min-w-48 rounded-sm border border-border-strong bg-raised py-1 text-xs shadow-xl";

function ExplorerMenu({
  x,
  y,
  testId,
  children,
}: {
  x: number;
  y: number;
  testId: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const pane = usePaneFrame();
  const [style, setStyle] = useState<CSSProperties>({ left: x, top: y, visibility: "hidden" });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const apply = () => {
      const frame = pane?.frame ?? paneFrameAtPoint(x, y, node);
      const place = placeContextMenu({
        x,
        y,
        menuWidth: node.scrollWidth,
        menuHeight: node.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        frame,
      });
      setStyle({
        left: place.left,
        top: place.top,
        maxHeight: place.maxHeight ?? undefined,
        visibility: "visible",
        overflowX: "hidden",
        overflowY: place.maxHeight ? "auto" : undefined,
      });
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, [x, y, pane, children]);
  return (
    <ul ref={ref} role="menu" data-testid={testId} className={explorerMenuClass} style={style} onClick={(event) => event.stopPropagation()}>
      {children}
    </ul>
  );
}

function findNode(nodes: BrowserNode[], id: string | null): BrowserNode | null {
  if (id == null || id === "") return null;
  for (const n of nodes) {
    if (n.id === id) return n;
    const c = findNode(n.children, id);
    if (c) return c;
  }
  return null;
}

function crumbsOf(nodes: BrowserNode[], currentId: string | null, rootLabel: string) {
  const chain: { id: string | null; name: string }[] = [];
  let id = currentId;
  const guard = new Set<string>();
  while (id) {
    if (guard.has(id)) break;
    guard.add(id);
    const n = findNode(nodes, id);
    if (!n) break;
    chain.unshift({ id: n.id, name: n.name });
    id = n.parentId;
  }
  return [{ id: null as string | null, name: rootLabel }, ...chain];
}

export type FileCompareSelect = {
  aId: string | null;
  bId: string | null;
  aLabel?: string;
  bLabel?: string;
  pickable: (id: string) => boolean;
  onToggle: (id: string) => void;
  onClear: (slot: "A" | "B") => void;
  onOpen: () => void;
};

function compareSlotOf(select: FileCompareSelect, id: string): "A" | "B" | null {
  if (select.aId === id) return "A";
  if (select.bId === id) return "B";
  return null;
}

/** Letter when picked, compare icon when not. A is a solid box, B is dashed, so the slot is not color alone. */
function ComparePickButton({
  name,
  slot,
  testId,
  onToggle,
}: {
  name: string;
  slot: "A" | "B" | null;
  testId: string;
  onToggle: () => void;
}) {
  const label = slot ? `Clear ${slot}, ${name}` : `Pick ${name} for compare`;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={slot != null}
      title={label}
      data-testid={testId}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-xs border bg-surface text-[10px] font-semibold text-fg hover:bg-raised",
        slot === "B" ? "border-dashed border-border" : "border-border",
        !slot && "text-muted",
      )}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {slot ? (
        <span data-testid={`compare-badge-${slot.toLowerCase()}`}>{slot}</span>
      ) : (
        <GitCompare className="size-3.5" aria-hidden />
      )}
    </button>
  );
}

function ComparePickChip({ slot, label, onClear }: { slot: "A" | "B"; label: string; onClear: () => void }) {
  return (
    <span
      className="inline-flex max-w-[11rem] items-center gap-0.5 rounded-xs border border-border bg-surface py-0.5 pl-1.5 pr-0.5 text-[11px] text-fg"
      data-testid={`vault-compare-chip-${slot.toLowerCase()}`}
    >
      <span className="truncate" title={`${slot}: ${label}`}>
        {slot}: {label}
      </span>
      <button
        type="button"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-xs text-muted hover:bg-raised hover:text-fg"
        aria-label={`Clear ${slot}, ${label}`}
        data-testid={`vault-compare-clear-${slot.toLowerCase()}`}
        onClick={(e) => {
          e.stopPropagation();
          onClear();
        }}
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
}

export function FileBrowser({
  testId = "file-browser",
  helpRoot,
  helpUpload,
  helpNewFolder,
  helpStatus,
  pathTestId = "explorer-path",
  contentsTestId = "explorer-contents",
  rootLabel,
  nodes,
  items,
  currentId,
  onNavigate,
  canEdit,
  allowNewFolder,
  allowUpload,
  allowPaste,
  rootDrop = false,
  clipboardHint,
  viewOnly = false,
  emptyRoot = "No folders yet.",
  emptyFolder = "This folder is empty. Drop files here or use Upload.",
  emptyLabel,
  lead,
  notice,
  pending = false,
  deleteDetail,
  deleteLines,
  deleteStep,
  deleteBlock,
  onOpen,
  onItemIntent,
  onDownload,
  onCut,
  onCopy,
  onPaste,
  onPasteAt,
  onRename,
  onDelete,
  onNewFolder,
  onUpload,
  onTrash,
  dragMime,
  encodeDrag,
  onDropItem,
  onDropFiles,
  extraMenu,
  view: viewProp,
  onViewChange,
  resetKey,
  renameRequest,
  className,
  trash,
  children,
  moduleId,
  revColumn = false,
  hideDisabledMenu = false,
  rowMenuButton = false,
  allowCopy = true,
  allowTrash = true,
  legend,
  extraActions,
  compareSelect,
  expandedIds,
  onExpandedIdsChange,
  scrollMemory = null,
  scrollFrame = false,
}: {
  testId?: string;
  helpRoot?: string;
  helpUpload?: string;
  helpNewFolder?: string;
  helpStatus?: string;
  pathTestId?: string;
  contentsTestId?: string;
  rootLabel: string;
  nodes: BrowserNode[];
  items: BrowserItem[];
  currentId: string | null;
  onNavigate: (id: string | null) => void;
  canEdit: boolean;
  allowNewFolder: boolean;
  allowUpload: boolean;
  allowPaste: boolean;
  /** Root accepts a drop (My Files). Job files do not. */
  rootDrop?: boolean;
  clipboardHint?: string | null;
  viewOnly?: boolean;
  emptyRoot?: string;
  emptyFolder?: string;
  emptyLabel?: string;
  /** Replaces the path crumbs, used while searching. */
  lead?: string;
  notice?: { text: string; bad?: boolean; nonce: number } | null;
  pending?: boolean;
  deleteDetail?: (items: BrowserItem[]) => string;
  /** Names listed in the confirm. Empty means the detail line is enough. */
  deleteLines?: (items: BrowserItem[]) => string[];
  /**
   * When this delete includes drawings, the confirm asks for step-up
   * before Move to Trash. An empty folder returns null.
   */
  deleteStep?: (items: BrowserItem[]) => { action: MajorAction; scope: string } | null;
  /** When set, Delete shows this instead of the Trash confirm. */
  deleteBlock?: (items: BrowserItem[]) => string | null;
  onOpen: (item: BrowserItem) => void;
  /** Hover or focus on a file row. Folders are not included. */
  onItemIntent?: (item: BrowserItem) => void;
  onDownload: (files: BrowserItem[]) => void;
  onCut: (items: BrowserItem[]) => void;
  onCopy: (items: BrowserItem[]) => void;
  onPaste: () => void;
  /** Paste into this folder. The toolbar paste still calls onPaste. */
  onPasteAt?: (folderId: string | null) => void;
  onRename: (item: BrowserItem, name: string) => void;
  onDelete: (items: BrowserItem[], grantId?: string) => void;
  onNewFolder: (parentId: string | null) => void;
  onUpload: (folderId?: string | null) => void;
  onTrash: () => void;
  dragMime?: string;
  encodeDrag?: (items: BrowserItem[]) => string;
  onDropItem?: (folderId: string, raw: string) => void;
  onDropFiles?: (folderId: string, files: File[]) => void;
  extraMenu?: (one: BrowserItem | null, picked: BrowserItem[]) => BrowserMenuItem[];
  view?: "list" | "grid";
  onViewChange?: (view: "list" | "grid") => void;
  resetKey?: string | number;
  renameRequest?: { key: string; nonce: number } | null;
  className?: string;
  trash?: ReactNode;
  children?: ReactNode;
  /** Which module adapter is driving this browser. */
  moduleId?: string;
  /** Rev column. My Files leaves this off. */
  revColumn?: boolean;
  /** Leave out menu rows the person cannot use. Toolbar buttons stay, disabled. */
  hideDisabledMenu?: boolean;
  /** A … button on each list row that opens the same menu as a right-click. */
  rowMenuButton?: boolean;
  allowCopy?: boolean;
  allowTrash?: boolean;
  legend?: FileLegendEntry[];
  extraActions?: (one: BrowserItem | null, picked: BrowserItem[]) => BrowserMenuItem[];
  compareSelect?: FileCompareSelect;
  /** When set, the folder tree expansion comes from the page URL. */
  expandedIds?: readonly string[];
  onExpandedIdsChange?: (ids: string[]) => void;
  /** Remember the list and tree scroll for this folder URL. */
  scrollMemory?: { path: string; locationKey?: string | null; ready: boolean } | null;
  /** The page is a fixed frame. The list and the folder tree scroll; the chrome does not. */
  scrollFrame?: boolean;
}) {
  const expandedControlled = onExpandedIdsChange != null;
  const [expandedState, setExpandedState] = useState<Set<string>>(new Set());
  const expanded = expandedControlled ? new Set(expandedIds ?? []) : expandedState;
  function commitExpanded(next: Set<string>) {
    if (onExpandedIdsChange) onExpandedIdsChange([...next]);
    else setExpandedState(next);
  }
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [viewState, setViewState] = useState<"list" | "grid">("list");
  const view = viewProp ?? viewState;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [treeMenu, setTreeMenu] = useState<{ x: number; y: number; node: BrowserNode } | null>(null);
  const [blankMenu, setBlankMenu] = useState<{ x: number; y: number } | null>(null);
  const [treePick, setTreePick] = useState<string | null>(null);
  const [treeRenaming, setTreeRenaming] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<BrowserItem[] | null>(null);
  const [deleteGrant, setDeleteGrant] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLElement>(null);
  const scrollMemoryRef = useRef(scrollMemory);
  const scrollAppliedRef = useRef<string | null>(null);
  scrollMemoryRef.current = scrollMemory;
  const scrollToken = scrollMemory?.ready ? scrollMemory.path : "";

  useLayoutEffect(() => {
    return () => {
      const memory = scrollMemoryRef.current;
      if (!memory?.ready) return;
      const list = listRef.current;
      const tree = treeRef.current;
      if (!list && !tree) return;
      const listTop = list?.scrollTop ?? 0;
      const treeTop = tree?.scrollTop ?? 0;
      if (scrollAppliedRef.current !== memory.path && listTop === 0 && treeTop === 0) return;
      try {
        writeVaultScroll(window.sessionStorage, memory, { list: listTop, tree: treeTop });
      } catch {
        /* private mode */
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (!scrollMemory?.ready) return;
    const token = scrollMemory.path;
    if (scrollAppliedRef.current === token) return;
    let saved: VaultScrollPoint | null = null;
    try {
      saved = readVaultScroll(window.sessionStorage, scrollMemory);
    } catch {
      scrollAppliedRef.current = token;
      return;
    }
    if (!saved) {
      if (scrollAppliedRef.current && scrollAppliedRef.current !== token) {
        if (listRef.current) listRef.current.scrollTop = 0;
        if (treeRef.current) treeRef.current.scrollTop = 0;
      }
      scrollAppliedRef.current = token;
      return;
    }
    let frames = 0;
    let raf = 0;
    let cancelled = false;
    const tick = () => {
      if (cancelled || !saved) return;
      const list = listRef.current;
      const tree = treeRef.current;
      const listFrame = list
        ? vaultScrollFrame({
            saved: saved.list,
            scrollHeight: list.scrollHeight,
            clientHeight: list.clientHeight,
            rowCount: items.length,
            frames,
          })
        : { offset: saved.list > 0 ? null : 0, waiting: saved.list > 0 };
      const treeFrame = tree
        ? vaultScrollFrame({
            saved: saved.tree,
            scrollHeight: tree.scrollHeight,
            clientHeight: tree.clientHeight,
            rowCount: Math.max(nodes.length, 1),
            frames,
          })
        : { offset: saved.tree > 0 ? null : 0, waiting: saved.tree > 0 };
      if (list && listFrame.offset != null) list.scrollTop = listFrame.offset;
      if (tree && treeFrame.offset != null) tree.scrollTop = treeFrame.offset;
      if ((listFrame.waiting || treeFrame.waiting) && frames < 12) {
        frames += 1;
        raf = requestAnimationFrame(tick);
        return;
      }
      if (!listFrame.waiting && !treeFrame.waiting) scrollAppliedRef.current = token;
    };
    tick();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [scrollToken, items.length, nodes.length, scrollMemory]);

  useEffect(() => {
    setSel(new Set());
    setAnchor(null);
    setRenaming(null);
    setTreePick(currentId);
  }, [currentId, resetKey]);

  useEffect(() => {
    if (!renameRequest) return;
    setSel(new Set([renameRequest.key]));
    setAnchor(renameRequest.key);
    setRenaming(renameRequest.key);
  }, [renameRequest?.nonce]);

  useEffect(() => {
    if (!notice) return;
    setNote({ text: notice.text, bad: notice.bad });
  }, [notice?.nonce]);

  const sorted = useMemo(() => sortBrowserItems(items, sort.key, sort.dir), [items, sort]);
  const picked = sorted.filter((i) => sel.has(i.key));
  const treeNode = treePick ? findNode(nodes, treePick) : null;
  const useTree = Boolean(treeNode) && picked.length === 0;
  const command = useTree && treeNode ? [nodeItem(treeNode)] : picked;
  const commandFiles = command.filter((item) => item.kind === "file");
  const commandFolders = command.filter((item) => item.kind === "folder");
  const lockedCommand = commandFolders.some((item) => item.locked);
  const oneCommand = command.length === 1 ? command[0] : null;
  const one = picked.length === 1 ? picked[0] : null;
  const canBase = browserCan({
    canEdit,
    allowNewFolder,
    allowUpload,
    allowPaste,
    picked: command.length,
    pickedFiles: commandFiles.length,
    lockedPicked: lockedCommand,
    oneLockedFolder: !!oneCommand && oneCommand.kind === "folder" && oneCommand.locked,
  });
  const undeletable = command.some((item) => item.undeletable);
  const can = { ...canBase, copy: canBase.copy && allowCopy, del: canBase.del && !undeletable };
  const actions = extraActions?.(one, picked) ?? [];

  function rememberScroll() {
    const memory = scrollMemoryRef.current;
    if (!memory?.ready) return;
    const list = listRef.current;
    const tree = treeRef.current;
    if (!list && !tree) return;
    try {
      writeVaultScroll(window.sessionStorage, memory, { list: list?.scrollTop ?? 0, tree: tree?.scrollTop ?? 0 });
    } catch {
      /* private mode */
    }
  }

  function go(id: string | null) {
    rememberScroll();
    setSel(new Set());
    setAnchor(null);
    setTreePick(id);
    onNavigate(id);
    if (!expandedControlled && id) {
      const n = findNode(nodes, id);
      if (n?.parentId) setExpandedState((s) => new Set(s).add(n.parentId!));
    }
  }

  function makeFolder(parentId: string | null) {
    if (parentId) {
      if (expandedControlled) {
        const next = new Set(expanded);
        next.add(parentId);
        commitExpanded(next);
      } else setExpandedState((s) => new Set(s).add(parentId));
    }
    onNewFolder(parentId);
  }

  function pasteInto(folderId: string | null) {
    if (onPasteAt) onPasteAt(folderId);
    else onPaste();
  }

  function renameCommand() {
    if (useTree && treeNode) startTreeRename(treeNode);
    else if (oneCommand) startRename(oneCommand);
  }

  function activate(item: BrowserItem) {
    if (item.kind === "folder") go(item.id);
    else {
      rememberScroll();
      onOpen(item);
    }
  }

  function click(item: BrowserItem, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    setTreePick(null);
    const next = applySelection(
      sorted.map((i) => i.key),
      sel,
      anchor,
      item.key,
      e,
    );
    setSel(next.sel);
    setAnchor(next.anchor);
  }

  function askDelete(list: BrowserItem[]) {
    if (!canEdit || !list.length) return;
    const block = fixedFolderBlock(list) ?? deleteBlock?.(list) ?? null;
    if (block) {
      setNote({ text: block, bad: true });
      return;
    }
    setDeleteGrant(null);
    setConfirm(list);
  }

  function startRename(item: BrowserItem) {
    const block = renameLockedBlock(item);
    if (block) {
      setNote({ text: block, bad: true });
      return;
    }
    setRenaming(item.key);
  }

  function startTreeRename(n: BrowserNode) {
    if (!canEdit) return;
    if (n.locked) {
      setNote({ text: `${n.name} is a fixed folder. It keeps its name.`, bad: true });
      return;
    }
    setTreeRenaming(n.id);
  }

  function nodeItem(n: BrowserNode): BrowserItem {
    const direct = n.children.find((c) => c.locked);
    return {
      key: `d${n.id}`,
      kind: "folder",
      id: n.id,
      name: n.name,
      locked: n.locked,
      holdsLockedName: direct?.name,
      type: "",
      size: -1,
      sizeLabel: "",
      at: "",
      by: "",
      status: "",
      statusWarn: false,
      versions: 0,
      childFolders: n.children.length,
      fileCount: 0,
      cut: false,
      undeletable: n.undeletable,
    };
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (renaming || treeRenaming != null || (e.target as HTMLElement).tagName === "INPUT") return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === "x" && can.cut) onCut(command);
    else if (mod && k === "c" && can.copy) onCopy(command);
    else if (mod && k === "v" && can.paste) pasteInto(currentId);
    else if (mod && k === "a") {
      setTreePick(null);
      setSel(new Set(sorted.map((i) => i.key)));
    }
    else if (e.key === "Delete" && canEdit && command.length) askDelete(command);
    else if (e.key === "F2" && oneCommand) {
      if (can.rename) renameCommand();
      else if (oneCommand.kind === "folder" && oneCommand.locked) setNote({ text: `${oneCommand.name} is a fixed folder. It keeps its name.`, bad: true });
      else return;
    } else if (e.key === "Enter" && oneCommand) activate(oneCommand);
    else if (e.key === "Backspace" && currentId) {
      const parent = findNode(nodes, currentId)?.parentId ?? null;
      go(parent);
    }     else if (e.key === "Escape") {
      setSel(new Set());
      setTreePick(null);
      setMenu(null);
      setTreeMenu(null);
      setBlankMenu(null);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      setTreePick(null);
      const at = sorted.findIndex((i) => i.key === anchor);
      const next = sorted[Math.max(0, Math.min(sorted.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) {
        setSel(new Set([next.key]));
        setAnchor(next.key);
      }
    } else return;
    e.preventDefault();
  }

  function dragStart(item: BrowserItem, e: DragEvent) {
    if (!canEdit || !encodeDrag || !dragMime) return e.preventDefault();
    setTreePick(null);
    const list = sel.has(item.key) ? picked : [item];
    if (list.some((i) => i.kind === "folder" && i.locked)) return e.preventDefault();
    if (!sel.has(item.key)) setSel(new Set([item.key]));
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(dragMime, encodeDrag(list));
  }

  const dropProps = (folderId: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!canEdit) return;
      const types = [...e.dataTransfer.types];
      if (!types.some((t) => t === dragMime || t === "Files")) return;
      e.preventDefault();
      setDropOn(folderId);
    },
    onDragLeave: () => setDropOn((v) => (v === folderId ? null : v)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropOn(null);
      const raw = dragMime ? e.dataTransfer.getData(dragMime) : "";
      if (raw) onDropItem?.(folderId, raw);
      else if (e.dataTransfer.files.length) onDropFiles?.(folderId, Array.from(e.dataTransfer.files));
    },
  });

  const crumbs = crumbsOf(nodes, currentId, rootLabel);
  const dropHere = currentId ?? (rootDrop ? "" : null);

  const tb = (label: string, icon: ReactNode, on: boolean, act: () => void, keys?: string, testid?: string, help?: string) => (
    <button
      type="button"
      title={keys ? `${label} (${keys})` : label}
      aria-label={label}
      data-testid={testid}
      data-help={help === "files-newfolder" ? "files-newfolder" : help}
      disabled={!on || pending}
      onClick={act}
      className="inline-flex h-8 items-center gap-1.5 rounded-xs px-2 text-xs text-fg hover:bg-raised disabled:cursor-not-allowed disabled:opacity-35 max-sm:px-2.5"
    >
      {icon}
      <span className="max-lg:sr-only">{label}</span>
    </button>
  );

  const menuItems: BrowserMenuItem[] = [
    { label: "Open", keys: "Enter", on: !!oneCommand, act: () => oneCommand && activate(oneCommand) },
    { label: "Download", on: can.download, act: () => onDownload(commandFiles) },
    ...(extraMenu?.(one, picked) ?? []),
    { label: "Cut", keys: "Ctrl+X", on: can.cut, act: () => onCut(command) },
    { label: "Copy", keys: "Ctrl+C", on: can.copy, act: () => onCopy(command) },
    { label: "Paste", keys: "Ctrl+V", on: can.paste, act: () => pasteInto(currentId) },
    {
      label: oneCommand?.kind === "folder" && oneCommand.locked ? "Rename (fixed folder)" : "Rename",
      keys: "F2",
      on: can.rename,
      act: () => renameCommand(),
    },
    {
      label: lockedCommand ? "Delete (fixed folder)" : "Delete",
      keys: "Del",
      on: can.del,
      act: () => askDelete(command),
      danger: true,
    },
    { label: "New folder", on: can.newFolder, act: () => makeFolder(currentId) },
    ...actions,
  ];
  const shownMenu = hideDisabledMenu ? menuItems.filter((item) => item.on) : menuItems;

  const setView = (v: "list" | "grid") => {
    if (onViewChange) onViewChange(v);
    else setViewState(v);
  };

  const treeRow = (n: BrowserNode, depth: number) => {
    const open = expanded.has(n.id);
    const here = currentId === n.id;
    const canOpen = n.children.length > 0;
    return (
      <li key={n.id}>
        <div
          {...dropProps(n.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu(null);
            setBlankMenu(null);
            setSel(new Set());
            setTreePick(n.id);
            setTreeMenu({ x: e.clientX, y: e.clientY, node: n });
          }}
          className={cn(
            "flex h-8 items-center gap-1 rounded-xs pr-2 text-xs max-sm:h-10",
            here ? "bg-ok/15 text-fg shadow-[inset_2px_0_0_var(--color-ok)]" : n.mine ? "bg-assist/10 text-fg/90 hover:bg-raised" : "text-fg/90 hover:bg-raised",
            dropOn === n.id && "ring-1 ring-ok",
          )}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          {canOpen ? (
            <button
              type="button"
              aria-label={open ? `Collapse ${n.name}` : `Expand ${n.name}`}
              className="flex size-5 items-center justify-center text-muted hover:text-fg"
              onClick={() => {
                const x = new Set(expanded);
                if (x.has(n.id)) x.delete(n.id);
                else x.add(n.id);
                commitExpanded(x);
              }}
            >
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          ) : (
            <span className="size-5" />
          )}
          {treeRenaming === n.id ? (
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <Folder className="size-3.5 shrink-0 text-warn" />
              <input
                autoFocus
                defaultValue={n.name}
                aria-label="New folder name"
                data-testid={`tree-rename-${n.name}`}
                className="h-6 min-w-0 flex-1 rounded-xs border border-ok/60 bg-bg px-1.5 text-xs outline-none"
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.currentTarget.dataset.done = "1";
                    setTreeRenaming(null);
                    onRename(nodeItem(n), e.currentTarget.value);
                  }
                  if (e.key === "Escape") setTreeRenaming(null);
                }}
                onBlur={(e) => {
                  if (e.currentTarget.dataset.done) return;
                  if (treeRenaming === n.id) {
                    setTreeRenaming(null);
                    onRename(nodeItem(n), e.currentTarget.value);
                  }
                }}
              />
            </span>
          ) : (
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              onClick={() => go(n.id)}
              onKeyDown={(e) => {
                if (e.key === "F2") {
                  e.preventDefault();
                  e.stopPropagation();
                  startTreeRename(n);
                } else if (e.key === "Delete") {
                  e.preventDefault();
                  e.stopPropagation();
                  setSel(new Set());
                  setTreePick(n.id);
                  askDelete([nodeItem(n)]);
                }
              }}
              title={n.locked ? `${n.name} is a fixed folder` : undefined}
              data-testid={`tree-${n.name}`}
            >
              {n.locked ? <FolderLock className="size-3.5 shrink-0 text-ok" /> : here ? <FolderOpen className="size-3.5 shrink-0 text-warn" /> : <Folder className="size-3.5 shrink-0 text-warn" />}
              <span className={cn("truncate", n.locked && "text-ok")}>{n.name}</span>
              {n.mine ? (
                <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-sm border border-assist bg-assist px-1 text-[10px] text-primary-fg" title="Checked out by you" data-testid={`tree-mine-${n.name}`}>
                  <User className="size-3" aria-hidden />
                  You
                </span>
              ) : null}
            </button>
          )}
        </div>
        {open && n.children.length ? <ul>{n.children.map((c) => treeRow(c, depth + 1))}</ul> : null}
      </li>
    );
  };

  const head = (key: SortKey, label: string, cls = "") => (
    <button
      type="button"
      className={cn("flex items-center gap-1 truncate text-left hover:text-fg", sort.key === key && "text-fg", cls)}
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : 1 }))}
    >
      {label}
      {sort.key === key ? sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
    </button>
  );
  const ready = Boolean(compareSelect?.aId && compareSelect?.bId);
  const COLS = compareSelect
    ? revColumn
      ? "grid-cols-[minmax(0,1fr)_6rem_2.25rem] sm:grid-cols-[minmax(0,1fr)_4.5rem_7rem_5rem_9.5rem_6rem_9rem_2.25rem]"
      : "grid-cols-[minmax(0,1fr)_6rem_2.25rem] sm:grid-cols-[minmax(0,1fr)_7rem_5rem_9.5rem_6rem_5.5rem_2.25rem]"
    : revColumn
      ? "grid-cols-[minmax(0,1fr)_6rem] sm:grid-cols-[minmax(0,1fr)_4.5rem_7rem_5rem_9.5rem_6rem_9rem]"
      : "grid-cols-[minmax(0,1fr)_6rem] sm:grid-cols-[minmax(0,1fr)_7rem_5rem_9.5rem_6rem_5.5rem]";
  const held = treeMenu ? treeMenu.node.children.some((c) => c.locked) || treeMenu.node.locked : false;
  const deleteStepNow = confirm ? (deleteStep?.(confirm) ?? null) : null;

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      onKeyDown={onKey}
      onClick={() => {
        setMenu(null);
        setTreeMenu(null);
        setBlankMenu(null);
        setLegendOpen(false);
      }}
      data-help={helpRoot === "job-folders" ? "job-folders" : helpRoot}
      data-module={moduleId}
      data-testid={testId}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface outline-none focus-visible:ring-1 focus-visible:ring-ok/50",
        PHONE_TAPS,
        className,
      )}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-bg/60 px-1.5 py-1">
        {tb("New folder", <FolderPlus className="size-4" />, can.newFolder, () => makeFolder(currentId), undefined, "tb-new-folder", helpNewFolder === "files-newfolder" ? "files-newfolder" : helpNewFolder)}
        <span data-help={helpUpload === "job-add-files" ? "job-add-files" : helpUpload === "files-upload" ? "files-upload" : helpUpload} className="contents">
          {tb("Upload", <Upload className="size-4" />, can.upload, () => onUpload(currentId), undefined, "tb-upload")}
        </span>
        <span className="mx-1 h-5 w-px bg-border" />
        {tb("Cut", <Scissors className="size-4" />, can.cut, () => onCut(command), "Ctrl+X", "tb-cut")}
        {tb("Copy", <Copy className="size-4" />, can.copy, () => onCopy(command), "Ctrl+C", "tb-copy")}
        {tb("Paste", <ClipboardPaste className="size-4" />, can.paste, () => pasteInto(currentId), "Ctrl+V", "tb-paste")}
        <span className="mx-1 h-5 w-px bg-border" />
        {tb("Rename", <Pencil className="size-4" />, can.rename, () => renameCommand(), "F2", "tb-rename")}
        {tb("Delete", <Trash2 className="size-4" />, can.del, () => askDelete(command), "Del", "tb-delete")}
        {tb("Download", <Download className="size-4" />, can.download, () => onDownload(commandFiles), undefined, "tb-download")}
        {tb("Trash", <Trash2 className="size-4" />, allowTrash, onTrash, undefined, "tb-trash")}
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            disabled={!action.on || pending}
            onClick={action.act}
            className="inline-flex h-8 items-center rounded-xs px-2 text-xs text-fg hover:bg-raised disabled:cursor-not-allowed disabled:opacity-35"
          >
            {action.label}
          </button>
        ))}
        {legend?.length ? (
          <button
            type="button"
            aria-label="Status key"
            aria-expanded={legendOpen}
            data-testid="file-legend"
            onClick={(event) => {
              event.stopPropagation();
              setLegendOpen((open) => !open);
            }}
            className="inline-flex h-8 items-center gap-1 rounded-xs px-2 text-xs text-muted hover:bg-raised hover:text-fg"
          >
            <Info className="size-3.5" aria-hidden />
            Key
          </button>
        ) : null}
        {compareSelect ? (
          <>
            <span className="mx-1 h-5 w-px bg-border" />
            {compareSelect.aId && compareSelect.aLabel ? (
              <ComparePickChip slot="A" label={compareSelect.aLabel} onClear={() => compareSelect.onClear("A")} />
            ) : null}
            {compareSelect.bId && compareSelect.bLabel ? (
              <ComparePickChip slot="B" label={compareSelect.bLabel} onClear={() => compareSelect.onClear("B")} />
            ) : null}
            <button
              type="button"
              title={ready ? "Compare A and B" : "Pick two files to compare"}
              aria-label={ready ? "Compare A and B" : "Compare, pick two files first"}
              data-testid="vault-compare-open"
              disabled={!ready || pending}
              onClick={(event) => {
                event.stopPropagation();
                compareSelect.onOpen();
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-xs px-2 text-xs text-fg hover:bg-raised disabled:cursor-not-allowed disabled:opacity-35 max-sm:px-2.5"
            >
              <GitCompare className="size-4" aria-hidden />
              <span className="max-lg:sr-only">Compare</span>
            </button>
          </>
        ) : null}
        <div className="ml-auto flex rounded-xs border border-border p-0.5">
          {(["list", "grid"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-label={v === "list" ? "Details view" : "Icons view"}
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn("flex h-6 w-7 items-center justify-center rounded-[3px]", view === v ? "bg-raised text-fg" : "text-muted hover:text-fg")}
            >
              {v === "list" ? <List className="size-3.5" /> : <LayoutGrid className="size-3.5" />}
            </button>
          ))}
        </div>
      </div>
      <nav aria-label="Path" className="flex shrink-0 items-center gap-1 border-b border-border px-2.5 py-1.5 text-xs" data-testid={pathTestId}>
        {lead ? (
          <span className="truncate font-semibold text-fg">{lead}</span>
        ) : (
          crumbs.map((c, i) => (
            <span key={`${c.id ?? "root"}-${i}`} className="flex min-w-0 items-center gap-1">
              {i ? <ChevronRight className="size-3 shrink-0 text-subtle" /> : null}
              <button
                type="button"
                {...(c.id != null ? dropProps(c.id) : rootDrop ? dropProps("") : {})}
                onClick={() => go(c.id)}
                className={cn("truncate rounded-xs px-1 py-0.5 hover:bg-raised", i === crumbs.length - 1 ? "font-semibold text-fg" : "text-muted", i === 0 && "tabular-nums")}
              >
                {c.name}
              </button>
            </span>
          ))
        )}
        {clipboardHint ? (
          <span className="ml-auto truncate text-[11px] text-muted" title="Clipboard">
            {clipboardHint}
          </span>
        ) : null}
      </nav>
      <div className="flex min-h-0 flex-1">
        <aside
          ref={treeRef}
          className={cn(
            "hidden w-52 shrink-0 overflow-y-auto border-r border-border p-1 sm:block",
            scrollFrame && "min-h-0",
          )}
          aria-label="Folders"
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu(null);
            setTreeMenu(null);
            setBlankMenu({ x: e.clientX, y: e.clientY });
          }}
        >
          <button
            type="button"
            {...(rootDrop ? dropProps("") : {})}
            onClick={() => go(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu(null);
              setTreeMenu(null);
              setSel(new Set());
              setTreePick(null);
              setBlankMenu({ x: e.clientX, y: e.clientY });
            }}
            className={cn(
              "mb-0.5 flex h-8 w-full items-center gap-1.5 rounded-xs px-2 text-left text-xs font-semibold",
              currentId == null && !lead ? "bg-ok/15 text-fg shadow-[inset_2px_0_0_var(--color-ok)]" : "hover:bg-raised",
              dropOn === "" && "ring-1 ring-ok",
            )}
          >
            <FolderOpen className="size-3.5 text-ok" />
            <span className="truncate tabular-nums">{rootLabel}</span>
          </button>
          <ul>{nodes.map((n) => treeRow(n, 1))}</ul>
        </aside>
        <div
          ref={listRef}
          className={cn("relative min-w-0 flex-1 overflow-auto", scrollFrame && "min-h-0")}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSel(new Set());
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            if (e.target === e.currentTarget) setSel(new Set());
            setMenu({ x: e.clientX, y: e.clientY });
          }}
          {...(dropHere != null ? dropProps(dropHere) : {})}
          data-testid={contentsTestId === "cubby-files" ? "cubby-files" : contentsTestId === "explorer-contents" ? "explorer-contents" : contentsTestId}
        >
          {view === "list" ? (
            <div role="grid" aria-multiselectable className="min-w-0 text-xs sm:min-w-[47rem]">
              <div className={cn("sticky top-0 z-10 grid gap-2 border-b border-border bg-surface px-3 py-1.5 text-[11px] font-medium text-muted", COLS)}>
                {head("name", "Name")}
                {head("at", "Modified", "sm:hidden")}
                {revColumn ? <span className="max-sm:hidden">Rev</span> : null}
                {head("type", "Type", "max-sm:hidden")}
                {head("size", "Size", "max-sm:hidden justify-end")}
                {head("at", "Modified", "max-sm:hidden")}
                {head("by", "Modified by", "max-sm:hidden")}
                <span className="max-sm:hidden" data-help={helpStatus === "job-checkout" ? "job-checkout" : helpStatus}>Status</span>
                {compareSelect ? (
                  <span className="justify-self-center" aria-label="Compare pick">
                    <GitCompare className="size-3.5" aria-hidden />
                  </span>
                ) : null}
              </div>
              {sorted.map((item) => (
                <Row
                  key={item.key}
                  item={item}
                  cols={COLS}
                  revColumn={revColumn}
                  menuButton={rowMenuButton}
                  selected={sel.has(item.key)}
                  renaming={renaming === item.key}
                  drop={item.kind === "folder" ? dropProps(item.id) : undefined}
                  dropOn={item.kind === "folder" && dropOn === item.id}
                  onClick={(e) => click(item, e)}
                  onOpen={() => activate(item)}
                  onItemIntent={onItemIntent}
                  showComparePick={Boolean(compareSelect)}
                  compareSlot={
                    compareSelect && item.kind === "file" && compareSelect.pickable(item.id)
                      ? compareSlotOf(compareSelect, item.id)
                      : undefined
                  }
                  onCompareToggle={
                    compareSelect && item.kind === "file" && compareSelect.pickable(item.id)
                      ? () => compareSelect.onToggle(item.id)
                      : undefined
                  }
                  onMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTreePick(null);
                    if (!sel.has(item.key)) {
                      setSel(new Set([item.key]));
                      setAnchor(item.key);
                    }
                    setMenu({ x: e.clientX, y: e.clientY });
                  }}
                  onDrag={(e) => dragStart(item, e)}
                  onRename={(name) => {
                    setRenaming(null);
                    onRename(item, name);
                  }}
                  onCancel={() => setRenaming(null)}
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1 p-2">
              {sorted.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  draggable={canEdit && !renaming}
                  onDragStart={(e) => dragStart(item, e)}
                  {...(item.kind === "folder" ? dropProps(item.id) : {})}
                  onClick={(e) => click(item, e)}
                  onDoubleClick={() => activate(item)}
                  onMouseEnter={() => {
                    if (item.kind === "file") onItemIntent?.(item);
                  }}
                  onFocus={() => {
                    if (item.kind === "file") onItemIntent?.(item);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTreePick(null);
                    if (!sel.has(item.key)) setSel(new Set([item.key]));
                    setMenu({ x: e.clientX, y: e.clientY });
                  }}
                  className={cn(
                    "flex flex-col items-center gap-1 rounded-sm border px-1.5 py-2 text-center",
                    sel.has(item.key) ? "border-ok/50 bg-ok/15" : "border-transparent hover:bg-raised",
                    item.cut && "opacity-50",
                  )}
                >
                  {item.kind === "folder" ? (
                    item.locked ? <FolderLock className="size-8 text-ok" /> : <Folder className="size-8 text-warn" />
                  ) : (
                    <FileIcon className="size-8 text-muted" />
                  )}
                  {compareSelect && item.kind === "file" && compareSelect.pickable(item.id) ? (
                    <ComparePickButton
                      name={item.name}
                      slot={compareSlotOf(compareSelect, item.id)}
                      testId={`compare-pick-${item.id}`}
                      onToggle={() => compareSelect.onToggle(item.id)}
                    />
                  ) : null}
                  {renaming === item.key ? (
                    <input
                      autoFocus
                      defaultValue={item.name}
                      aria-label="New name"
                      className="h-6 w-full rounded-xs border border-ok/60 bg-bg px-1 text-[11px] outline-none"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          e.currentTarget.dataset.done = "1";
                          setRenaming(null);
                          onRename(item, e.currentTarget.value);
                        }
                        if (e.key === "Escape") setRenaming(null);
                      }}
                      onBlur={(e) => {
                        if (e.currentTarget.dataset.done) return;
                        setRenaming(null);
                        onRename(item, e.currentTarget.value);
                      }}
                    />
                  ) : (
                    <span className="line-clamp-2 break-all text-[11px] leading-tight">{item.name}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          {!sorted.length ? (
            <p className="px-3 py-8 text-center text-xs text-muted">{emptyLabel ?? (currentId == null ? emptyRoot : emptyFolder)}</p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t border-border bg-bg/60 px-2.5 py-1 text-[11px] text-muted" data-testid="explorer-status">
        <span>
          {sorted.length} item{sorted.length === 1 ? "" : "s"}
        </span>
        {command.length ? <span>{command.length} selected</span> : null}
        {viewOnly ? <span>View only</span> : null}
        {note ? <span className={cn("ml-auto truncate", note.bad ? "text-danger" : "text-fg")}>{note.text}</span> : null}
      </div>
      {legendOpen && legend?.length ? (
        <div
          role="dialog"
          aria-label="Status key"
          data-testid="file-legend-panel"
          className="absolute right-2 top-12 z-20 w-fit rounded-sm border border-border-strong bg-surface p-2 text-xs shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <ul className="flex flex-col gap-1">
            {legend.map((entry) => (
              <li key={entry.label}>
                <Mark mark={{ text: entry.label, tone: entry.tone, icon: entry.icon }} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {children}
      {menu ? (
        <ExplorerMenu x={menu.x} y={menu.y} testId="explorer-menu">
          {shownMenu.map((m) => (
            <li key={m.label}>
              <button
                type="button"
                role="menuitem"
                disabled={!m.on}
                onClick={() => {
                  setMenu(null);
                  rememberScroll();
                  m.act();
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-6 px-3 py-1.5 text-left hover:bg-ok/15 disabled:opacity-35 disabled:hover:bg-transparent max-sm:py-2.5",
                  m.danger && "text-danger",
                )}
              >
                {m.label}
                {m.keys ? <span className="text-[10px] text-muted">{m.keys}</span> : null}
              </button>
            </li>
          ))}
          <LinkCubbyMenuRows
            wrap="li"
            className="flex w-full items-center px-3 py-1.5 text-left hover:bg-ok/15 max-sm:py-2.5"
            onDone={() => setMenu(null)}
          />
        </ExplorerMenu>
      ) : null}
      {treeMenu ? (
        <ExplorerMenu x={treeMenu.x} y={treeMenu.y} testId="explorer-tree-menu">
          {[
            { label: "Open", on: true, act: () => go(treeMenu.node.id), fixed: false, danger: false, keys: undefined as string | undefined },
            { label: "New folder", on: can.newFolder, act: () => makeFolder(treeMenu.node.id), fixed: false, danger: false, keys: undefined as string | undefined },
            { label: "Upload", on: can.upload, act: () => onUpload(treeMenu.node.id), fixed: false, danger: false, keys: undefined as string | undefined },
            { label: "Cut", keys: "Ctrl+X", on: can.cut && !treeMenu.node.locked, act: () => onCut([nodeItem(treeMenu.node)]), fixed: treeMenu.node.locked, danger: false },
            { label: "Paste", keys: "Ctrl+V", on: can.paste, act: () => pasteInto(treeMenu.node.id), fixed: false, danger: false },
            {
              label: treeMenu.node.locked ? "Rename (fixed folder)" : "Rename",
              keys: "F2",
              on: canEdit && !treeMenu.node.locked,
              act: () => startTreeRename(treeMenu.node),
              fixed: treeMenu.node.locked,
              danger: false,
            },
            {
              label: held ? "Delete (fixed folder)" : "Delete",
              keys: "Del",
              on: canEdit && !treeMenu.node.undeletable && !held,
              act: () => {
                setSel(new Set());
                setTreePick(treeMenu.node.id);
                askDelete([nodeItem(treeMenu.node)]);
              },
              fixed: held,
              danger: true,
            },
          ].filter((item) => (hideDisabledMenu ? item.on : true)).map((m) => (
            <li key={m.label}>
              <button
                type="button"
                role="menuitem"
                disabled={!m.on}
                onClick={() => {
                  setTreeMenu(null);
                  m.act();
                }}
                data-testid={`tree-menu-${m.label.split(" ")[0].toLowerCase()}`}
                className={cn(
                  "flex w-full items-center justify-between gap-6 px-3 py-1.5 text-left hover:bg-ok/15 disabled:opacity-35 disabled:hover:bg-transparent max-sm:py-2.5",
                  m.fixed && "opacity-50",
                  m.danger && !m.fixed && "text-danger",
                )}
              >
                {m.label}
                {m.keys ? <span className="text-[10px] text-muted">{m.keys}</span> : null}
              </button>
            </li>
          ))}
          <LinkCubbyMenuRows
            wrap="li"
            className="flex w-full items-center px-3 py-1.5 text-left hover:bg-ok/15 max-sm:py-2.5"
            onDone={() => setTreeMenu(null)}
          />
        </ExplorerMenu>
      ) : null}
      {blankMenu && (!hideDisabledMenu || can.newFolder || can.paste) ? (
        <ul
          role="menu"
          data-testid="explorer-tree-blank-menu"
          className="fixed z-50 min-w-48 rounded-sm border border-border-strong bg-raised py-1 text-xs shadow-xl"
          style={{ left: Math.min(blankMenu.x, window.innerWidth - 210), top: Math.min(blankMenu.y, window.innerHeight - 120) }}
          onClick={(e) => e.stopPropagation()}
        >
          {[
            { label: "New folder", on: can.newFolder, act: () => makeFolder(currentId) },
            { label: "Paste", on: can.paste, act: () => pasteInto(currentId) },
          ].filter((item) => (hideDisabledMenu ? item.on : true)).map((m) => (
            <li key={m.label}>
              <button
                type="button"
                role="menuitem"
                disabled={!m.on}
                onClick={() => {
                  setBlankMenu(null);
                  m.act();
                }}
                data-testid={`tree-blank-${m.label.split(" ")[0].toLowerCase()}`}
                className="flex w-full items-center px-3 py-1.5 text-left hover:bg-ok/15 disabled:opacity-35 disabled:hover:bg-transparent max-sm:py-2.5"
              >
                {m.label}
              </button>
            </li>
          ))}
          <LinkCubbyMenuRows
            wrap="li"
            className="flex w-full items-center px-3 py-1.5 text-left hover:bg-ok/15 max-sm:py-2.5"
            onDone={() => setBlankMenu(null)}
          />
        </ul>
      ) : null}
      {trash}
      {confirm ? (
        <PaneModal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Confirm delete">
          <BulkConfirm
            lines={(deleteLines?.(confirm) ?? confirm.map((item) => item.name)).slice()}
            detail={deleteDetail ? deleteDetail(confirm) : "You can restore it from Trash."}
            footer={
              <>
                {deleteStepNow ? (
                  <MajorStepUp
                    key={`${deleteStepNow.action}:${deleteStepNow.scope}`}
                    action={deleteStepNow.action}
                    scope={deleteStepNow.scope}
                    onGrant={setDeleteGrant}
                    idPrefix="browser-delete"
                  />
                ) : null}
                <div className="mt-4 flex justify-end gap-2">
                  <button type="button" autoFocus={!deleteStepNow} className="h-9 rounded-sm border border-border bg-raised px-3 text-sm" onClick={() => setConfirm(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-delete"
                    disabled={deleteStepNow != null && deleteGrant === null}
                    className="h-9 rounded-sm border border-danger/30 bg-danger/15 px-3 text-sm text-danger hover:bg-danger/25 disabled:opacity-40"
                    onClick={() => {
                      if (deleteStepNow && deleteGrant === null) return;
                      const list = confirm;
                      const grant = deleteGrant ?? "";
                      setConfirm(null);
                      setDeleteGrant(null);
                      setSel(new Set());
                      onDelete(list, grant);
                      boxRef.current?.focus();
                    }}
                  >
                    Move to Trash
                  </button>
                </div>
              </>
            }
          />
        </PaneModal>
      ) : null}
    </div>
  );
}

function Row({
  item,
  cols,
  revColumn,
  menuButton,
  showComparePick,
  compareSlot,
  onCompareToggle,
  selected,
  renaming,
  drop,
  dropOn,
  onClick,
  onOpen,
  onItemIntent,
  onMenu,
  onDrag,
  onRename,
  onCancel,
}: {
  item: BrowserItem;
  cols: string;
  revColumn: boolean;
  menuButton?: boolean;
  showComparePick?: boolean;
  compareSlot?: "A" | "B" | null;
  onCompareToggle?: () => void;
  selected: boolean;
  renaming: boolean;
  drop?: Record<string, unknown>;
  dropOn: boolean;
  onClick: (e: MouseEvent) => void;
  onOpen: () => void;
  onItemIntent?: (item: BrowserItem) => void;
  onMenu: (e: MouseEvent) => void;
  onDrag: (e: DragEvent) => void;
  onRename: (name: string) => void;
  onCancel: () => void;
}) {
  const file = item.kind === "file";
  return (
    <div
      role="row"
      aria-selected={selected}
      draggable={!renaming}
      onDragStart={onDrag}
      {...drop}
      onClick={onClick}
      onDoubleClick={onOpen}
      onMouseEnter={() => {
        if (file) onItemIntent?.(item);
      }}
      onContextMenu={onMenu}
      data-testid={`row-${item.name}`}
      data-rail={item.rail ?? undefined}
      className={cn(
        "grid cursor-default select-none items-center gap-2 border-b border-border/40 px-3 py-1 max-sm:py-2.5",
        cols,
        item.rail === "info" && "border-l-[3px] border-l-assist",
        item.rail === "warn" && "border-l-[3px] border-l-warn",
        item.rail === "danger" && "border-l-[3px] border-l-danger",
        item.dim && "text-muted",
        selected
          ? "bg-ok/15 shadow-[inset_2px_0_0_var(--color-ok)]"
          : item.rail === "info"
            ? "bg-assist/10 hover:bg-assist/15"
            : item.rail === "warn"
              ? "bg-warn/10 hover:bg-warn/15"
              : item.rail === "danger"
                ? "bg-danger/10 hover:bg-danger/15"
                : "hover:bg-raised/70",
        item.cut && "opacity-50",
        dropOn && "ring-1 ring-inset ring-ok",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        {item.kind === "folder" ? (
          item.locked ? <FolderLock className="size-4 shrink-0 text-ok" /> : <Folder className="size-4 shrink-0 text-warn" />
        ) : (
          <FileIcon className={cn("size-4 shrink-0", item.iconTone === "accent" ? "text-primary" : item.iconTone === "info" ? "text-assist" : "text-muted")} />
        )}
        {renaming ? (
          <input
            autoFocus
            defaultValue={item.name}
            aria-label="New name"
            className="h-6 min-w-0 flex-1 rounded-xs border border-ok/60 bg-bg px-1.5 text-xs outline-none"
            onFocus={(e) => {
              const dot = file ? item.name.lastIndexOf(".") : -1;
              e.currentTarget.setSelectionRange(0, dot > 0 ? dot : item.name.length);
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.currentTarget.dataset.done = "1";
                onRename(e.currentTarget.value);
              }
              if (e.key === "Escape") onCancel();
            }}
            onBlur={(e) => {
              if (e.currentTarget.dataset.done) return;
              onRename(e.currentTarget.value);
            }}
          />
        ) : (
          <button
            type="button"
            className={cn(
              "truncate text-left hover:underline",
              item.kind === "folder" && item.locked && "text-ok",
              file && "font-mono text-[11px]",
              item.dim && "text-muted",
            )}
            onMouseEnter={() => {
              if (file) onItemIntent?.(item);
            }}
            onFocus={() => {
              if (file) onItemIntent?.(item);
            }}
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey) return;
              e.stopPropagation();
              onClick(e);
              onOpen();
            }}
            title={`Open ${item.name}`}
          >
            {item.name}
          </button>
        )}
        {file && item.versions > 1 ? <span className="shrink-0 rounded-xs border border-border px-1 text-[10px] text-muted">v{item.versions}</span> : null}
        {menuButton ? (
          <button
            type="button"
            aria-label={`Actions for ${item.name}`}
            data-testid={`row-menu-${item.name}`}
            className="ml-auto shrink-0 rounded-xs px-1.5 text-sm leading-none text-fg hover:bg-raised"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onMenu(e);
            }}
          >
            …
          </button>
        ) : null}
      </span>
      <span className="truncate text-[11px] text-muted sm:hidden">{browserStamp(item.at)}</span>
      {revColumn ? (
        <span className="max-sm:hidden">{item.revMark ? <Mark mark={item.revMark} /> : null}</span>
      ) : null}
      <span className="truncate text-muted max-sm:hidden">{file ? item.type : "File folder"}</span>
      <span className="text-right tabular-nums text-muted max-sm:hidden">{item.sizeLabel}</span>
      <span className="truncate tabular-nums text-muted max-sm:hidden">{browserStamp(item.at)}</span>
      <span className={cn("truncate text-muted max-sm:hidden", item.dim && "text-muted")}>{item.by}</span>
      <span className="max-sm:hidden">
        {item.statusMark ? (
          <Mark mark={item.statusMark} />
        ) : (
          <span className={cn("truncate", item.statusWarn ? "text-warn" : item.status ? "text-ok" : "")}>{item.status}</span>
        )}
      </span>
      {showComparePick ? (
        <span className="flex justify-center">
          {onCompareToggle ? (
            <ComparePickButton
              name={item.name}
              slot={compareSlot ?? null}
              testId={`compare-pick-${item.id}`}
              onToggle={onCompareToggle}
            />
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

const MARK_ICON: Record<FileMarkIcon, typeof CircleCheck> = {
  check: CircleCheck,
  user: User,
  users: Users,
  lock: Lock,
  draft: Pencil,
  archive: Archive,
  rev: CircleCheck,
};

/** Filled chip. The ink is the palette's button text, which clears the tone on every shop theme. */
const SOLID: Record<FileTone, string> = {
  ok: "border-ok bg-ok text-primary-fg",
  info: "border-assist bg-assist text-primary-fg",
  warn: "border-warn bg-warn text-primary-fg",
  danger: "border-danger bg-danger text-primary-fg",
  muted: "border-muted bg-muted text-primary-fg",
  accent: "border-primary bg-primary text-primary-fg",
};

const QUIET: Record<FileTone, string> = {
  ok: "border-transparent text-ok",
  info: "border-transparent text-assist",
  warn: "border-transparent text-warn",
  danger: "border-transparent text-danger",
  muted: "border-transparent text-muted",
  accent: "border-transparent text-primary",
};

/** Icon plus words. A solid chip is the tone itself. A quiet mark is dim text. */
function Mark({ mark }: { mark: FileMark }) {
  const Icon = MARK_ICON[mark.icon];
  const solid = mark.fill !== "quiet";
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] font-medium",
        solid ? SOLID[mark.tone] : QUIET[mark.tone],
      )}
      title={mark.text}
      data-tone={mark.tone}
      data-fill={solid ? "solid" : "quiet"}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{mark.text}</span>
    </span>
  );
}
