import { useRouter, useRouterState } from "@tanstack/react-router";
import { AppWindow, ArrowLeft, ArrowRight, Check, Columns2, GripVertical, Info, Lock, Monitor, PanelRightClose, Pin, PinOff, X } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { EstimateFinder } from "@/components/estimate-finder";
import { applyFrameBox, bindFrameBox } from "@/lib/split-frame-place";
import { isWindowsPanePath, splitIframeHeld, WINDOWS_IFRAME_HOLD_MS } from "@/lib/windows-pane-core";
import { registerWindowsSlot, subscribeWindowsLive } from "@/lib/windows-slot";
import { ThemeRoot } from "@/components/theme-root";
import { ContextMenu, menuRowHandlers, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { cn } from "@/lib/cn";
import { moduleTitle } from "@/lib/modules";
import type { HeaderModule } from "@/lib/nav-rail";
import { getSplitPicks, getSplitWindows, recordSplitPick, saveSplitWindows } from "@/lib/page-split-picks";
import {
  PAGE_SPLIT_DEFAULT_PERCENT,
  PAGE_SPLIT_EMBED_CAP,
  PAGE_SPLIT_MESSAGE,
  PAGE_SPLIT_PATH_EVENT,
  PAGE_SPLIT_SESSION_KEY,
  applySplitPickAt,
  alignSplitWidths,
  exchangeSplitSlots,
  fitSplitPins,
  splitSlotAtX,
  splitStepTarget,
  closeExtraPanes,
  closeSplitPane,
  hrefForSplitPanes,
  reuseSplitFrames,
  bumpSplitUsage,
  clampSplitWidths,
  embedHref,
  equalSplitWidths,
  hrefWithSplit,
  isEmbedSearch,
  markSessionEnded,
  mergeSplitUsage,
  moduleSplitPath,
  pagePath,
  pageSplitStorageKey,
  parsePageSplitLayout,
  parseSplitUsage,
  parseSplitWindowPlaces,
  readSplitMessage,
  readSplitParams,
  sanitizeSplitPath,
  serializePageSplitMemory,
  sortSplitChoices,
  insertSplitWidths,
  mergeSplitWindowPlaces,
  openSplitModuleWindow,
  rememberSplitWindowPlace,
  splitAddAvailable,
  splitControlOnPane,
  splitLimitNotice,
  splitModuleFromWindowName,
  splitModuleWindowSize,
  splitPlaceChoices,
  splitPopupHref,
  splitScreenOffers,
  splitWindowBoxFor,
  splitWindowFeatureList,
  splitWindowName,
  splitWindowsStorageKey,
  splitModuleChoices,
  splitPaneLimit,
  splitPickerAction,
  splitPickerCursor,
  splitPickerItems,
  splitPickerStart,
  splitPicksStorageKey,
  splitPointerAction,
  splitShown,
  splitSignInPath,
  splitTargetFromHref,
  splitToggleAvailable,
  splitViewAvailable,
  splitVisibleCount,
  splitWidthStep,
  widthsFromDivider,
  type SplitChoice,
  type SplitLimitNotice,
  type SplitPickerItem,
  type SplitPlaceChoice,
  type SplitScreenInput,
  type SplitScreenOffer,
  type SplitUsage,
  type SplitWindowPlace,
} from "@/lib/page-split-core";
import { placeContextMenu, type MenuPlacement } from "@/lib/ui/context-menu";
import { paneFrameFromElement, viewportBox } from "@/lib/ui/pane-frame";
import { PaneFrame } from "@/components/ui/pane-frame";

type Loc = { pathname: string; searchStr: string; hash: string };

function useLoc(): Loc {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const hash = useRouterState({ select: (s) => s.location.hash });
  return { pathname, searchStr, hash };
}

function inSplitFrame(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const frame = window.frameElement;
    return frame instanceof HTMLElement && frame.dataset.pageSplit === "1";
  } catch {
    return true;
  }
}

/** Chromeless when this document is an extra pane. Known on the first client render. */
export function useEmbeddedPane(search: string): boolean {
  const [byFrame] = useState(inSplitFrame);
  return isEmbedSearch(search) || byFrame;
}

/**
 * After a real signed-in session ends, tell the other panes. A first visit
 * while signed out does not broadcast, so a logged-out tab cannot kick a live one.
 */
export function useSplitSessionBeacon() {
  const { user, isPending } = useCurrentUserState();
  const had = useRef(false);
  useEffect(() => {
    if (user) had.current = true;
  }, [user]);
  useEffect(() => {
    if (!had.current || isPending || user) return;
    markSessionEnded();
  }, [user, isPending]);
}

/** Every pane listens. A sign-out in any one sends all of them to sign-in. */
export function SplitSessionSync() {
  const { pathname, searchStr } = useLoc();
  useEffect(() => {
    function leave() {
      if (splitSignInPath(window.location.pathname)) return;
      window.location.assign("/login");
    }
    function onStorage(event: StorageEvent) {
      if (event.key === PAGE_SPLIT_SESSION_KEY && event.newValue) leave();
    }
    function onMessage(event: MessageEvent) {
      const message = readSplitMessage(event.data, event.origin, window.location.origin);
      if (!message) return;
      if (message.type === "signed-out") {
        leave();
        return;
      }
      for (const frame of document.querySelectorAll("iframe[data-page-split]")) {
        if (!(frame instanceof HTMLIFrameElement) || event.source !== frame.contentWindow) continue;
        if (frame.dataset.splitRole === "main") {
          window.dispatchEvent(new CustomEvent(PAGE_SPLIT_PATH_EVENT, { detail: { index: -1, path: message.path } }));
          return;
        }
        const index = Number(frame.dataset.splitIndex);
        if (!Number.isInteger(index)) return;
        window.dispatchEvent(new CustomEvent(PAGE_SPLIT_PATH_EVENT, { detail: { index, path: message.path } }));
        return;
      }
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  useEffect(() => {
    if (window.parent === window) return;
    let ours = isEmbedSearch(searchStr);
    try {
      const frame = window.frameElement;
      ours = ours || (frame instanceof HTMLElement && frame.dataset.pageSplit === "1");
    } catch {
      ours = true;
    }
    if (!ours) return;
    const path = sanitizeSplitPath(pagePath(pathname, searchStr));
    if (path) window.parent.postMessage({ source: PAGE_SPLIT_MESSAGE, type: "path", path }, window.location.origin);
    if (splitSignInPath(pathname)) markSessionEnded();
  }, [pathname, searchStr]);

  return null;
}

export type SplitPaneModel = { id: string; path: string; src: string };

export type PageSplitApi = {
  embed: boolean;
  available: boolean;
  shown: boolean;
  enabled: boolean;
  canAdd: boolean;
  /** Set when another page will not open. Null while this window still has room. */
  limitNotice: SplitLimitNotice | null;
  panes: SplitPaneModel[];
  widths: number[];
  columnRef: RefObject<HTMLDivElement | null>;
  rowRef: RefObject<HTMLDivElement | null>;
  /** Open the picked path beside `afterPane` (0 is the main page). Omit to add at the end. */
  addPath: (path: string, afterPane?: number) => boolean;
  closeExtras: () => void;
  closePane: (index: number) => void;
  /** Close the main page. The next page becomes the address. */
  closeMain: () => void;
  /** Set when the main page is a kept frame, so closing it did not reload that page. */
  adoptedMain: { id: string; path: string } | null;
  /** One flag per slot, main first. A pinned page cannot be dragged and a drop onto it is refused. */
  pins: boolean[];
  togglePin: (slot: number) => void;
  /** Exchange two slots (0 is the main page). False when refused: pinned, same slot, or out of range. */
  moveSlots: (from: number, to: number) => boolean;
  /** Move a slot one step toward `step`, skipping pinned slots. False when there is nowhere to go. */
  stepSlot: (slot: number, step: -1 | 1) => boolean;
  focusPane: (index: number) => void;
  /** Clear the pane highlight and return to the main page. */
  focusMain: () => void;
  /**
   * Move between the main page and a pane, or reorder two panes.
   * "main" swaps with that pane. Two pane indexes reorder in one step.
   */
  moveWindow: (from: "main" | number, to: "main" | number) => void;
  /** Pane index that has focus, or null when the main page has it. */
  focusedIndex: number | null;
  setWidths: (next: number[]) => void;
};

let paneSerial = 0;
function nextPaneId(): string {
  paneSerial += 1;
  return `split-${paneSerial}`;
}

const SPLIT_PARK_ID = "crok-split-park";

type FrameRec = {
  id: string;
  path: string;
  node: HTMLElement;
  windows: boolean;
  loaded: boolean;
  releaseSlot: (() => void) | null;
};

const loadListeners = new Set<() => void>();

function notifyFrameLoads() {
  for (const fn of loadListeners) fn();
}

function subscribeFrameLoads(fn: () => void): () => void {
  loadListeners.add(fn);
  return () => loadListeners.delete(fn);
}

/** Extra-page documents. They live outside the route tree so a new address does not reload them. */
const frames = new Map<string, FrameRec>();
let extraIds: string[] = [];
let adopted: FrameRec | null = null;
let keptWidths: number[] = [];
let keptPins: boolean[] = [];
/** The next layout write is dropped so a route change cannot put the old split back. */
let splitWriteBlocks = 0;
/** The next mount must not reopen a split this close just cleared. */
let skipSplitRestore = false;
let frameFocus: (index: number) => void = () => {};

function parkHost(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  let host = document.getElementById(SPLIT_PARK_ID);
  if (host) return host;
  host = document.createElement("div");
  host.id = SPLIT_PARK_ID;
  host.setAttribute("data-page-split-park", "");
  // Fixed frames stay in this host for their whole life. Moving an iframe reloads it.
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.pointerEvents = "none";
  host.style.zIndex = "20";
  document.body.appendChild(host);
  return host;
}

function hideFrame(node: HTMLElement) {
  node.style.visibility = "hidden";
  node.style.pointerEvents = "none";
  node.dataset.splitHidden = "1";
}

function createFrame(path: string, paneIndex: number, windowsPresent: boolean, windowsReady: boolean): FrameRec | null {
  const src = embedHref(path);
  if (!src || typeof document === "undefined") return null;
  const windows = isWindowsPanePath(path);
  const node = windows ? document.createElement("div") : document.createElement("iframe");
  node.dataset.pageSplit = "1";
  if (windows) node.dataset.windowsSlot = "";
  node.className = "border-0 bg-bg";
  node.title = windows ? "Windows" : "Split page";
  node.style.position = "fixed";
  node.style.zIndex = "20";
  node.style.border = "0";
  hideFrame(node);
  const rec: FrameRec = { id: nextPaneId(), path, node, windows, loaded: false, releaseSlot: null };
  if (!windows && node instanceof HTMLIFrameElement) {
    node.referrerPolicy = "same-origin";
    const hold = splitIframeHeld({
      index: paneIndex,
      windows: false,
      windowsPresent,
      windowsReady,
      earlierDeferredLoaded: paneIndex <= 2,
    });
    if (!hold) {
      node.src = src;
      node.dataset.splitArmed = "1";
    }
    node.addEventListener("load", () => {
      if (node.dataset.splitArmed !== "1") return;
      rec.loaded = true;
      notifyFrameLoads();
    });
    node.addEventListener("focus", () => {
      const raw = node.dataset.splitIndex;
      if (raw == null || raw === "") return;
      const index = Number(raw);
      if (Number.isInteger(index)) frameFocus(index);
    });
  }
  frames.set(rec.id, rec);
  parkHost()?.appendChild(node);
  if (windows) {
    rec.loaded = true;
    rec.releaseSlot = registerWindowsSlot(node);
  }
  return rec;
}

function armHeldFrames(windowsPresent: boolean, windowsReady: boolean) {
  const list = extraFrames();
  let earlierDeferredLoaded = true;
  for (let i = 0; i < list.length; i += 1) {
    const rec = list[i]!;
    const paneIndex = i + 1;
    const deferred = windowsPresent && paneIndex >= 2 && !rec.windows;
    const hold = splitIframeHeld({
      index: paneIndex,
      windows: rec.windows,
      windowsPresent,
      windowsReady,
      earlierDeferredLoaded,
    });
    if (deferred) earlierDeferredLoaded = earlierDeferredLoaded && rec.loaded && !hold;
    if (hold || rec.windows || !(rec.node instanceof HTMLIFrameElement)) continue;
    if (rec.node.dataset.splitArmed === "1") continue;
    const src = embedHref(rec.path);
    if (!src) continue;
    rec.node.src = src;
    rec.node.dataset.splitArmed = "1";
  }
}

function destroyFrame(rec: FrameRec) {
  frames.delete(rec.id);
  if (adopted?.id === rec.id) adopted = null;
  rec.releaseSlot?.();
  rec.node.remove();
}

function extraFrames(): FrameRec[] {
  return extraIds.flatMap((id) => {
    const rec = frames.get(id);
    return rec ? [rec] : [];
  });
}

/** Keep a frame for each extra path, in order. A path that is already open keeps that document. */
function reconcileExtraFrames(paths: readonly string[]): boolean {
  const prev = extraFrames();
  const used = new Set<string>();
  const next: FrameRec[] = [];
  let cursor = 0;
  for (const path of paths) {
    let found: FrameRec | undefined;
    for (let index = cursor; index < prev.length; index += 1) {
      const rec = prev[index];
      if (rec && rec.path === path && !used.has(rec.id)) {
        found = rec;
        cursor = index + 1;
        break;
      }
    }
    if (!found) {
      const created = createFrame(path, next.length + 1, splitWindowsPresent, splitWindowsReady);
      if (!created) continue;
      found = created;
    }
    used.add(found.id);
    next.push(found);
  }
  for (const rec of prev) {
    if (!used.has(rec.id)) destroyFrame(rec);
  }
  const changed = prev.length !== next.length || next.some((rec, index) => rec.id !== prev[index]?.id || rec.path !== prev[index]?.path);
  extraIds = next.map((rec) => rec.id);
  return changed;
}

let splitWindowsPresent = false;
let splitWindowsReady = false;

function persistSplitLayout(userId: string, paths: readonly string[], widths: readonly number[], pins: readonly boolean[] = keptPins) {
  if (!userId || typeof localStorage === "undefined") return;
  const percent = widths[0] ?? PAGE_SPLIT_DEFAULT_PERCENT;
  const aligned = alignSplitWidths(paths, widths.length === paths.length + 1 ? widths : null, percent);
  try {
    localStorage.setItem(
      pageSplitStorageKey(userId),
      serializePageSplitMemory({
        on: paths.length > 0,
        percent: aligned[0] ?? percent,
        path: paths[0] ?? null,
        paths,
        widths: aligned,
        pins: fitSplitPins(pins, paths.length + 1),
      }),
    );
  } catch {
    /* ignore */
  }
}

function fitSplitWidths(current: readonly number[], panes: number): number[] {
  if (panes <= 1) return [100];
  if (current.length === panes) return current.slice();
  if (current.length > panes) return current.slice(0, panes);
  if (current.length === 0) return equalSplitWidths(panes);
  const extra = panes - current.length;
  const share = 100 / panes;
  const scaled = current.map((width) => (width * (panes - extra)) / panes);
  return [...scaled, ...Array.from({ length: extra }, () => share)];
}

export function usePageSplit(embed: boolean): PageSplitApi {
  const router = useRouter();
  const { user } = useCurrentUserState();
  const userId = user?.id ?? "";
  const loc = useLoc();
  const locRef = useRef(loc);
  locRef.current = loc;
  const [viewport, setViewport] = useState(0);
  const [screenAvail, setScreenAvail] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [widthsState, setWidthsState] = useState<number[]>(() =>
    keptWidths.length > 0 ? keptWidths.slice() : [PAGE_SPLIT_DEFAULT_PERCENT, 100 - PAGE_SPLIT_DEFAULT_PERCENT],
  );
  const [remembered, setRemembered] = useState<string[]>([]);
  const [pinsState, setPinsState] = useState<boolean[]>(() => keptPins.slice());
  const pinsRef = useRef<boolean[]>([]);
  pinsRef.current = pinsState;
  const [ready, setReady] = useState(false);
  const [focused, setFocused] = useState<number | null>(null);
  const [paneRev, setPaneRev] = useState(0);
  const [windowsLive, setWindowsLive] = useState(false);
  const [loadGen, setLoadGen] = useState(0);
  const [holdReady, setHoldReady] = useState(false);
  const columnRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const widthMemory = useRef<number[]>([]);
  const focusedRef = useRef<number | null>(null);
  const keepFocus = useRef(false);
  const urlPaths = embed ? [] : readSplitParams(loc.searchStr);
  const urlPathsRef = useRef<string[]>([]);
  urlPathsRef.current = urlPaths;
  const visibleTotal = splitVisibleCount({ viewportWidth: viewport, containerWidth, embedded: urlPaths.length });
  const visiblePaths = urlPaths.slice(0, Math.max(0, visibleTotal - 1));
  const visibleKey = visiblePaths.join("\n");
  const visibleRef = useRef(0);
  visibleRef.current = visiblePaths.length;
  const enabled = urlPaths.length > 0;
  const available = !embed && splitToggleAvailable(viewport, containerWidth);
  const shown =
    !embed &&
    splitShown({ enabled, viewportWidth: viewport, containerWidth }) &&
    visiblePaths.length > 0;
  const openTotal = urlPaths.length > 0 ? 1 + urlPaths.length : 1;
  const canAdd = !embed && available && splitAddAvailable({ viewportWidth: viewport, containerWidth, panes: openTotal });
  const limitNotice = embed
    ? null
    : splitLimitNotice({
        viewportWidth: viewport,
        containerWidth,
        screenAvailWidth: screenAvail,
        panes: openTotal,
      });
  const canAddRef = useRef(canAdd);
  canAddRef.current = canAdd;
  const containerWidthRef = useRef(0);
  containerWidthRef.current = containerWidth;
  /** Pane index of a page just inserted, so its width lands beside the pane that asked. */
  const widthInsertAt = useRef<number | null>(null);

  const urlKey = urlPaths.join("\n");
  const currentMain = embed ? null : sanitizeSplitPath(pagePath(loc.pathname, loc.searchStr, loc.hash));
  const windowsPresent =
    !embed && Boolean((currentMain && isWindowsPanePath(currentMain)) || urlPaths.some((path) => isWindowsPanePath(path)));
  splitWindowsPresent = windowsPresent;
  splitWindowsReady = windowsLive || holdReady;
  const adoptedMain = !embed && adopted && currentMain && adopted.path === currentMain ? { id: adopted.id, path: adopted.path } : null;
  const panes: SplitPaneModel[] = (embed ? [] : extraFrames()).map((rec) => ({
    id: rec.id,
    path: rec.path,
    src: rec.node instanceof HTMLIFrameElement ? rec.node.src : "",
  }));
  void paneRev;
  frameFocus = (index: number) => {
    focusedRef.current = index;
    setFocused(index);
  };

  useEffect(() => {
    // Both values are CSS pixels. Zoom and a real resize fire these listeners,
    // so a locked row enables as soon as the window is wide enough.
    const apply = () => {
      setViewport(window.innerWidth);
      const avail = window.screen?.availWidth;
      setScreenAvail(typeof avail === "number" && Number.isFinite(avail) && avail > 0 ? avail : window.innerWidth);
    };
    apply();
    window.addEventListener("resize", apply);
    const visual = window.visualViewport;
    visual?.addEventListener("resize", apply);
    return () => {
      window.removeEventListener("resize", apply);
      visual?.removeEventListener("resize", apply);
    };
  }, []);

  useEffect(() => {
    const el = columnRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setContainerWidth(el.clientWidth);
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, [embed]);

  useEffect(() => {
    if (embed || !userId || ready) return;
    if (skipSplitRestore) {
      skipSplitRestore = false;
      setReady(true);
      return;
    }
    let layout = parsePageSplitLayout(null);
    try {
      layout = parsePageSplitLayout(localStorage.getItem(pageSplitStorageKey(userId)));
    } catch {
      /* ignore */
    }
    setWidthsState(layout.widths);
    keptWidths = layout.widths.slice();
    keptPins = layout.pins.slice();
    setPinsState(layout.pins);
    widthMemory.current = layout.widths;
    setRemembered(layout.paths);
    setReady(true);
    const here = locRef.current;
    if (
      readSplitParams(here.searchStr).length === 0 &&
      layout.on &&
      layout.paths.length > 0 &&
      splitViewAvailable(window.innerWidth)
    ) {
      const room = splitVisibleCount({
        viewportWidth: window.innerWidth,
        containerWidth: 0,
        embedded: layout.paths.length,
      });
      const next = layout.paths.slice(0, Math.max(0, room - 1));
      if (next.length === 0) return;
      router.history.replace(hrefWithSplit(here.pathname, here.searchStr, here.hash, next));
    }
  }, [embed, userId, ready, router]);

  useEffect(() => {
    if (!shown || widthsState.length !== urlPaths.length + 1) return;
    widthMemory.current = widthsState;
  }, [shown, widthsState, urlPaths.length]);

  useEffect(() => {
    if (embed || !userId || !ready) return;
    if (splitWriteBlocks > 0) {
      splitWriteBlocks -= 1;
      return;
    }
    const paths = enabled ? urlPathsRef.current : remembered;
    const widths =
      widthsState.length === paths.length + 1
        ? widthsState
        : widthMemory.current.length === paths.length + 1
          ? widthMemory.current
          : alignSplitWidths(paths, null, widthsState[0] ?? PAGE_SPLIT_DEFAULT_PERCENT);
    try {
      localStorage.setItem(
        pageSplitStorageKey(userId),
        serializePageSplitMemory({
          on: enabled && paths.length > 0,
          percent: widths[0] ?? PAGE_SPLIT_DEFAULT_PERCENT,
          path: paths[0] ?? null,
          paths,
          widths,
          pins: fitSplitPins(pinsState, paths.length + 1),
        }),
      );
    } catch {
      /* ignore */
    }
  }, [embed, userId, ready, enabled, remembered, urlKey, widthsState, pinsState]);

  const adoptedId = adoptedMain?.id ?? "";
  // Before paint, so a fixed editor reads the split and sizes to the pane.
  // The class stays put between updates. Removing it in cleanup flips Windows off and back on.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const splitOn = shown || adoptedId !== "";
    root.classList.toggle("crok-page-split", splitOn);
  }, [shown, adoptedId]);
  useLayoutEffect(() => {
    return () => document.documentElement.classList.remove("crok-page-split");
  }, []);

  useEffect(() => {
    if (embed || !isEmbedSearch(loc.searchStr) || window.parent !== window) return;
    try {
      const frame = window.frameElement;
      if (frame instanceof HTMLElement && frame.dataset.pageSplit === "1") return;
    } catch {
      return;
    }
    const keep = readSplitParams(loc.searchStr);
    router.history.replace(hrefWithSplit(loc.pathname, loc.searchStr, loc.hash, keep));
  }, [embed, loc.searchStr, loc.pathname, loc.hash, router]);

  const visiblePathsRef = useRef<string[]>([]);
  visiblePathsRef.current = visiblePaths;

  useLayoutEffect(() => {
    if (embed) return;
    const current = sanitizeSplitPath(pagePath(locRef.current.pathname, locRef.current.searchStr, locRef.current.hash));
    if (adopted && (!current || current !== adopted.path)) {
      const rec = adopted;
      adopted = null;
      destroyFrame(rec);
    }
    // Width 0 means the window has not been measured. Dropping frames here would reload them on the next pass.
    if (viewport === 0) return;
    const changed = reconcileExtraFrames(visiblePathsRef.current);
    if (changed) setPaneRev((count) => count + 1);
  }, [embed, visibleKey, viewport, loc.pathname, loc.searchStr, loc.hash]);

  useEffect(() => subscribeWindowsLive(setWindowsLive), []);
  useEffect(() => subscribeFrameLoads(() => setLoadGen((n) => n + 1)), []);
  useEffect(() => {
    if (embed || !windowsPresent || windowsLive) {
      setHoldReady(false);
      return;
    }
    const timer = window.setTimeout(() => setHoldReady(true), WINDOWS_IFRAME_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [embed, windowsPresent, windowsLive]);
  useEffect(() => {
    if (embed) return;
    armHeldFrames(windowsPresent, windowsLive || holdReady);
  }, [embed, windowsPresent, windowsLive, holdReady, loadGen, paneRev, visibleKey]);

  useEffect(() => {
    if (!shown) return;
    const panes = visiblePaths.length + 1;
    const measured = containerWidth;
    const insertAt = widthInsertAt.current;
    widthInsertAt.current = null;
    setPinsState((prev) => {
      const next =
        insertAt != null && prev.length + 1 === panes
          ? [...prev.slice(0, insertAt), false, ...prev.slice(insertAt)]
          : fitSplitPins(prev, panes);
      keptPins = next;
      return next.length === prev.length && next.every((flag, index) => flag === prev[index]) ? prev : next;
    });
    setWidthsState((prev) => {
      const source =
        prev.length === panes
          ? prev
          : insertAt != null && prev.length + 1 === panes
            ? insertSplitWidths(prev, insertAt, measured)
            : fitSplitWidths(prev, panes);
      const next = clampSplitWidths(source, measured);
      if (next.length === prev.length && next.every((width, index) => width === prev[index])) {
        keptWidths = prev.slice();
        return prev;
      }
      keptWidths = next.slice();
      return next;
    });
  }, [shown, containerWidth, visibleKey, visiblePaths.length]);

  useEffect(() => {
    if (focused != null && focused >= visiblePaths.length) {
      focusedRef.current = null;
      setFocused(null);
    }
  }, [focused, visiblePaths.length]);

  const assignAndPush = useCallback(
    (next: string[], index: number, path: string) => {
      const src = embedHref(path);
      if (!src) return;
      const current = extraIds[index] ? frames.get(extraIds[index]!) : undefined;
      const windows = isWindowsPanePath(path);
      let changed = false;
      if (current && current.windows === windows) {
        if (current.path !== path) {
          current.path = path;
          changed = true;
          if (current.node instanceof HTMLIFrameElement) {
            current.loaded = false;
            current.node.src = src;
            current.node.dataset.splitArmed = "1";
          }
        }
      } else {
        if (current) destroyFrame(current);
        const created = createFrame(path, index + 1, splitWindowsPresent || windows, splitWindowsReady);
        if (!created) return;
        extraIds[index] = created.id;
        changed = true;
      }
      extraIds = extraIds.slice(0, next.length);
      if (changed) setPaneRev((n) => n + 1);
      setRemembered(next);
      const here = locRef.current;
      const currentPaths = readSplitParams(here.searchStr);
      if (currentPaths.length === next.length && currentPaths.every((item, itemIndex) => item === next[itemIndex])) return;
      router.history.push(hrefWithSplit(here.pathname, here.searchStr, here.hash, next));
    },
    [router],
  );

  const commitPins = useCallback((next: boolean[]) => {
    keptPins = next.slice();
    setPinsState(next);
  }, []);

  const closePane = useCallback(
    (index: number) => {
      const here = locRef.current;
      const mainPath = sanitizeSplitPath(pagePath(here.pathname, here.searchStr, here.hash));
      if (!mainPath) return;
      const result = closeSplitPane({ mainPath, extraPaths: urlPathsRef.current, index: index + 1 });
      if (!result) return;
      if (focusedRef.current === index) {
        focusedRef.current = null;
        setFocused(null);
      } else if (focusedRef.current != null && focusedRef.current > index) {
        focusedRef.current -= 1;
        setFocused(focusedRef.current);
      }
      commitPins(pinsRef.current.filter((_, slot) => slot !== index + 1));
      setRemembered(result.extraPaths.length > 0 ? result.extraPaths : urlPathsRef.current);
      router.history.push(hrefWithSplit(here.pathname, here.searchStr, here.hash, result.extraPaths));
    },
    [router, commitPins],
  );

  const closeMain = useCallback(() => {
    const here = locRef.current;
    const mainPath = sanitizeSplitPath(pagePath(here.pathname, here.searchStr, here.hash));
    if (!mainPath) return;
    const result = closeSplitPane({ mainPath, extraPaths: urlPathsRef.current, index: 0 });
    if (!result) return;
    commitPins(pinsRef.current.slice(1));
    const planned = reuseSplitFrames(extraFrames(), 0);
    if (planned?.promoted) {
      if (adopted && adopted.id !== planned.promoted.id) destroyFrame(adopted);
      adopted = planned.promoted;
      adopted.path = result.mainPath;
      extraIds = planned.frames.map((rec) => rec.id);
    }
    if (keptWidths.length > 1) {
      const rest = keptWidths.slice(1);
      const sum = rest.reduce((total, width) => total + width, 0);
      keptWidths = sum > 0 ? rest.map((width) => (width / sum) * 100) : rest;
      setWidthsState(keptWidths.slice());
    }
    if (focusedRef.current === 0) {
      focusedRef.current = null;
      setFocused(null);
    } else if (focusedRef.current != null && focusedRef.current > 0) {
      focusedRef.current -= 1;
      setFocused(focusedRef.current);
    }
    splitWriteBlocks += 1;
    skipSplitRestore = true;
    persistSplitLayout(userId, result.extraPaths, keptWidths);
    setRemembered(result.extraPaths);
    setPaneRev((n) => n + 1);
    const href = hrefForSplitPanes(result.mainPath, result.extraPaths);
    if (!href) return;
    router.history.push(href);
  }, [router, userId, commitPins]);

  const addPath = useCallback(
    (path: string, afterPane?: number) => {
      if (!canAddRef.current) return false;
      const room = Math.min(PAGE_SPLIT_EMBED_CAP, Math.max(0, splitPaneLimit(window.innerWidth) - 1));
      const current = urlPathsRef.current;
      const after = afterPane == null ? current.length : afterPane;
      const result = applySplitPickAt({ paths: current, pick: path, room, after });
      if (!result.added) return false;
      const added = result.paths[result.index];
      if (!added || !embedHref(added)) return false;
      widthInsertAt.current = result.index + 1;
      if (reconcileExtraFrames(result.paths)) setPaneRev((n) => n + 1);
      setRemembered(result.paths);
      focusedRef.current = result.index;
      setFocused(result.index);
      const here = locRef.current;
      const currentPaths = readSplitParams(here.searchStr);
      if (currentPaths.length === result.paths.length && currentPaths.every((item, itemIndex) => item === result.paths[itemIndex])) {
        return true;
      }
      router.history.push(hrefWithSplit(here.pathname, here.searchStr, here.hash, result.paths));
      return true;
    },
    [router],
  );

  const closeExtras = useCallback(() => {
    const here = locRef.current;
    const mainPath = sanitizeSplitPath(pagePath(here.pathname, here.searchStr, here.hash));
    if (!mainPath) return;
    const result = closeExtraPanes({ mainPath, extraPaths: urlPathsRef.current });
    if (!result) return;
    setRemembered(urlPathsRef.current);
    commitPins(pinsRef.current.slice(0, 1));
    router.history.push(hrefWithSplit(here.pathname, here.searchStr, here.hash, null));
  }, [router, commitPins]);

  const swapPane = useCallback(
    (index: number) => {
      const here = locRef.current;
      const paths = urlPathsRef.current;
      const target = paths[index];
      if (!target) return;
      const left = adopted?.path ?? sanitizeSplitPath(pagePath(here.pathname, here.searchStr, here.hash));
      if (!left) return;
      const extra = extraIds[index] ? frames.get(extraIds[index]!) : undefined;
      if (!extra) return;
      const next = paths.slice();
      next[index] = left;
      if (adopted && adopted.id !== extra.id) {
        const previous = adopted;
        previous.path = left;
        adopted = extra;
        extraIds[index] = previous.id;
      } else {
        const fresh = createFrame(left, index + 1, splitWindowsPresent || isWindowsPanePath(left), splitWindowsReady);
        if (!fresh) return;
        extraIds[index] = fresh.id;
        adopted = extra;
      }
      adopted.path = target;
      splitWriteBlocks += 1;
      skipSplitRestore = true;
      persistSplitLayout(userId, next, keptWidths);
      setRemembered(next);
      setPaneRev((n) => n + 1);
      const href = hrefForSplitPanes(target, next);
      if (!href) return;
      router.history.push(href);
    },
    [router, userId],
  );

  const focusPane = useCallback((index: number) => {
    focusedRef.current = index;
    setFocused(index);
    const frame = document.querySelector(`iframe[data-split-index="${index}"]`);
    if (frame instanceof HTMLIFrameElement) frame.focus();
  }, []);

  const focusMain = useCallback(() => {
    focusedRef.current = null;
    setFocused(null);
    const active = document.activeElement;
    if (active instanceof HTMLIFrameElement && active.dataset.pageSplit === "1") active.blur();
  }, []);

  const togglePin = useCallback(
    (slot: number) => {
      const total = urlPathsRef.current.length + 1;
      if (slot < 0 || slot >= total) return;
      const next = fitSplitPins(pinsRef.current, total);
      next[slot] = !next[slot];
      commitPins(next);
    },
    [commitPins],
  );

  /**
   * Exchange two slots. Two extra pages trade places by moving their frame records and
   * their address entries together, so neither iframe is rebuilt: the slot only changes
   * where the fixed frame is drawn. A move that involves the main page goes through
   * swapPane, which hands the pane's live frame to the main slot.
   */
  const moveSlots = useCallback(
    (from: number, to: number): boolean => {
      const paths = urlPathsRef.current.slice();
      const total = paths.length + 1;
      const result = exchangeSplitSlots(
        Array.from({ length: total }, (_, slot) => slot),
        pinsRef.current,
        from,
        to,
      );
      if (!result) return false;
      if (extraIds.length !== paths.length) return false;
      const widths = keptWidths.length === total ? keptWidths.slice() : null;
      if (widths) {
        const held = widths[from] as number;
        widths[from] = widths[to] as number;
        widths[to] = held;
        keptWidths = widths.slice();
        setWidthsState(widths);
      }
      commitPins(result.pins);
      if (from === 0 || to === 0) {
        swapPane(Math.max(from, to) - 1);
        return true;
      }
      const a = from - 1;
      const b = to - 1;
      const heldId = extraIds[a]!;
      extraIds[a] = extraIds[b]!;
      extraIds[b] = heldId;
      const heldPath = paths[a]!;
      paths[a] = paths[b]!;
      paths[b] = heldPath;
      if (focusedRef.current === a) focusedRef.current = b;
      else if (focusedRef.current === b) focusedRef.current = a;
      setFocused(focusedRef.current);
      setPaneRev((n) => n + 1);
      setRemembered(paths);
      const here = locRef.current;
      router.history.push(hrefWithSplit(here.pathname, here.searchStr, here.hash, paths));
      return true;
    },
    [router, swapPane, commitPins],
  );

  const stepSlot = useCallback(
    (slot: number, step: -1 | 1): boolean => {
      const total = urlPathsRef.current.length + 1;
      const target = splitStepTarget(pinsRef.current, total, slot, step);
      return target == null ? false : moveSlots(slot, target);
    },
    [moveSlots],
  );

  const moveWindow = useCallback(
    (from: "main" | number, to: "main" | number) => {
      moveSlots(from === "main" ? 0 : from + 1, to === "main" ? 0 : to + 1);
    },
    [moveSlots],
  );

  const setWidths = useCallback((next: number[]) => {
    const width = rowRef.current?.clientWidth || containerWidthRef.current;
    const clamped = clampSplitWidths(next, width);
    keptWidths = clamped.slice();
    setWidthsState(clamped);
  }, []);

  useEffect(() => {
    if (embed) return;
    function onPath(event: Event) {
      const detail = (event as CustomEvent<{ index?: number; path?: string }>).detail;
      const clean = sanitizeSplitPath(detail?.path);
      if (!clean || !Number.isInteger(detail?.index)) return;
      const index = detail!.index!;
      const here = locRef.current;
      if (index === -1) {
        if (!adopted || adopted.path === clean) return;
        adopted.path = clean;
        const href = hrefForSplitPanes(clean, readSplitParams(here.searchStr));
        if (!href) return;
        setPaneRev((n) => n + 1);
        router.history.replace(href);
        return;
      }
      const paths = readSplitParams(here.searchStr);
      if (index < 0 || index >= paths.length || paths[index] === clean) return;
      const rec = extraIds[index] ? frames.get(extraIds[index]!) : undefined;
      if (rec) rec.path = clean;
      const next = paths.slice();
      next[index] = clean;
      setRemembered(next);
      router.history.replace(hrefWithSplit(here.pathname, here.searchStr, here.hash, next));
    }
    window.addEventListener(PAGE_SPLIT_PATH_EVENT, onPath);
    return () => window.removeEventListener(PAGE_SPLIT_PATH_EVENT, onPath);
  }, [embed, router]);

  useEffect(() => {
    if (embed) return;
    // A click inside an embedded page focuses that frame without a parent focusin event.
    function onBlur() {
      window.setTimeout(() => {
        const el = document.activeElement;
        if (!(el instanceof HTMLIFrameElement) || el.dataset.pageSplit !== "1") return;
        const index = Number(el.dataset.splitIndex);
        if (!Number.isInteger(index)) return;
        focusedRef.current = index;
        setFocused(index);
      }, 0);
    }
    function onPointerDown(event: PointerEvent) {
      if (event.ctrlKey || event.metaKey || event.button === 1 || keepFocus.current) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("iframe[data-page-split], [data-nav-split], [data-page-split-chrome]")) return;
      focusedRef.current = null;
      setFocused(null);
    }
    window.addEventListener("blur", onBlur);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [embed]);

  const openTargetRef = useRef<(path: string) => void>(() => {});
  openTargetRef.current = (path: string) => {
    const clean = sanitizeSplitPath(path);
    if (!clean) return;
    const paths = urlPathsRef.current;
    const visible = visibleRef.current;
    const focus = focusedRef.current;
    if (focus != null && focus >= 0 && focus < visible && focus < paths.length) {
      assignAndPush(
        paths.map((item, index) => (index === focus ? clean : item)),
        focus,
        clean,
      );
      return;
    }
    if (canAddRef.current && paths.length < PAGE_SPLIT_EMBED_CAP) {
      const next = [...paths, clean];
      assignAndPush(next, next.length - 1, clean);
      focusedRef.current = next.length - 1;
      setFocused(next.length - 1);
      return;
    }
    if (paths.length === 0) return;
    const index = Math.min(paths.length, visible) - 1;
    if (index < 0) return;
    assignAndPush(
      paths.map((item, itemIndex) => (itemIndex === index ? clean : item)),
      index,
      clean,
    );
  };

  useEffect(() => {
    if (embed || !available) return;
    function onEvent(event: MouseEvent) {
      if (event.ctrlKey || event.metaKey || event.button === 1) keepFocus.current = true;
      const action = splitPointerAction({
        type: event.type,
        button: event.button,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
      });
      if (action === "ignore") return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (!anchor.closest("[data-nav-split]")) return;
      const path = splitTargetFromHref(anchor.getAttribute("href") || "", window.location.origin);
      if (!path) return;
      event.preventDefault();
      if (action === "prevent") return;
      event.stopPropagation();
      openTargetRef.current(path);
      keepFocus.current = false;
    }
    function clearKeep() {
      // Focus can move after mouseup returns. Hold the pane until that settles.
      window.setTimeout(() => {
        keepFocus.current = false;
      }, 0);
    }
    document.addEventListener("mousedown", onEvent, true);
    document.addEventListener("click", onEvent, true);
    document.addEventListener("auxclick", onEvent, true);
    document.addEventListener("mouseup", clearKeep, true);
    return () => {
      document.removeEventListener("mousedown", onEvent, true);
      document.removeEventListener("click", onEvent, true);
      document.removeEventListener("auxclick", onEvent, true);
      document.removeEventListener("mouseup", clearKeep, true);
    };
  }, [embed, available]);

  useEffect(() => {
    if (embed || !userId) return;
    const moduleId = splitModuleFromWindowName(window.name);
    if (!moduleId) return;
    let timer = 0;
    const publish = () => {
      const width = Math.round(window.outerWidth);
      const height = Math.round(window.outerHeight);
      if (width < 640 || height < 480) return;
      const place: SplitWindowPlace = {
        mode: "window",
        label: "",
        left: Math.round(window.screenX),
        top: Math.round(window.screenY),
        width,
        height,
        at: Date.now(),
      };
      let current: Record<string, SplitWindowPlace> = {};
      try {
        const raw = localStorage.getItem(splitWindowsStorageKey(userId));
        if (raw) current = parseSplitWindowPlaces(JSON.parse(raw));
      } catch {
        current = {};
      }
      const next = rememberSplitWindowPlace(current, moduleId, place);
      try {
        localStorage.setItem(splitWindowsStorageKey(userId), JSON.stringify(next));
      } catch {
        /* private mode: the server copy still saves */
      }
      void saveSplitWindows({ data: { places: next } }).catch(() => {});
    };
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(publish, 600);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("pagehide", publish);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pagehide", publish);
    };
  }, [embed, userId]);

  return {
    embed,
    available,
    shown,
    enabled,
    canAdd,
    limitNotice,
    panes,
    widths: widthsState,
    columnRef,
    rowRef,
    addPath,
    closeExtras,
    closePane,
    closeMain,
    adoptedMain,
    pins: fitSplitPins(pinsState, panes.length + 1),
    togglePin,
    moveSlots,
    stepSlot,
    focusPane,
    focusMain,
    moveWindow,
    focusedIndex: focused,
    setWidths,
  };
}

function readSplitUsageCache(userId: string): SplitUsage {
  try {
    const raw = localStorage.getItem(splitPicksStorageKey(userId));
    if (!raw) return {};
    return parseSplitUsage(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeSplitUsageCache(userId: string, usage: SplitUsage) {
  try {
    localStorage.setItem(splitPicksStorageKey(userId), JSON.stringify(usage));
  } catch {
    /* private mode: the server copy still saves when the next pick lands */
  }
}

/** Cached counts first. The server copy fills in behind the open list. */
function useSplitUsage(): { usage: SplitUsage; remember: (id: string) => void } {
  const { user } = useCurrentUserState();
  const userId = user?.id ?? "";
  const [usage, setUsage] = useState<SplitUsage>({});

  useLayoutEffect(() => {
    if (!userId) return;
    setUsage(readSplitUsageCache(userId));
    let cancel = false;
    void getSplitPicks()
      .then((next) => {
        if (cancel) return;
        setUsage((prev) => {
          const merged = mergeSplitUsage(prev, next);
          writeSplitUsageCache(userId, merged);
          return merged;
        });
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [userId]);

  const remember = useCallback(
    (id: string) => {
      const at = Date.now();
      setUsage((prev) => {
        const next = bumpSplitUsage(prev, id, at);
        if (userId) writeSplitUsageCache(userId, next);
        return next;
      });
      void recordSplitPick({ data: { id } })
        .then((next) => {
          setUsage((prev) => {
            const merged = mergeSplitUsage(prev, next);
            if (userId) writeSplitUsageCache(userId, merged);
            return merged;
          });
        })
        .catch(() => {});
    },
    [userId],
  );

  return { usage, remember };
}

function placeIcon(kind: SplitPlaceChoice["kind"]) {
  if (kind === "window") return <AppWindow className="size-3.5 shrink-0" aria-hidden />;
  if (kind === "screen" || kind === "ask") return <Monitor className="size-3.5 shrink-0" aria-hidden />;
  return <Columns2 className="size-3.5 shrink-0" aria-hidden />;
}

function SplitModulePicker({
  buttonRef,
  items,
  query,
  cursor,
  notice,
  places,
  placeId,
  blocked,
  onQuery,
  onCursor,
  onChoose,
  onPlace,
  onClose,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  items: readonly SplitPickerItem[];
  query: string;
  cursor: number;
  notice: SplitLimitNotice | null;
  places: readonly SplitPlaceChoice[];
  placeId: string;
  blocked: boolean;
  onQuery: (next: string) => void;
  onCursor: (next: number) => void;
  onChoose: (item: SplitPickerItem) => void;
  onPlace: (id: string) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [place, setPlace] = useState<MenuPlacement | null>(null);
  const rawAt = items.length ? ((cursor % items.length) + items.length) % items.length : 0;
  const at = items[rawAt]?.kind === "locked" ? splitPickerStart(items) : rawAt;
  const activeId = items[at] && items[at].kind !== "locked" ? `page-split-opt-${items[at].id}` : undefined;
  const itemsRef = useRef(items);
  const atRef = useRef(at);
  const chooseRef = useRef(onChoose);
  const closeRef = useRef(onClose);
  const cursorRef = useRef(onCursor);
  itemsRef.current = items;
  atRef.current = at;
  chooseRef.current = onChoose;
  closeRef.current = onClose;
  cursorRef.current = onCursor;

  useLayoutEffect(() => {
    const node = panelRef.current;
    const button = buttonRef.current;
    if (!node || !button) return;
    const measure = () => {
      const box = button.getBoundingClientRect();
      const next = placeContextMenu({
        x: box.left,
        y: box.bottom + 4,
        menuWidth: Math.max(node.scrollWidth, node.getBoundingClientRect().width),
        menuHeight: node.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        frame: paneFrameFromElement(button, viewportBox(window.innerWidth, window.innerHeight)),
      });
      setPlace((prev) =>
        prev && prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [buttonRef, items, query, places, blocked, notice]);

  useEffect(() => {
    if (!place) return;
    inputRef.current?.focus();
  }, [place]);

  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      closeRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const list = itemsRef.current;
      const current = list.length ? ((atRef.current % list.length) + list.length) % list.length : 0;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const next = splitPickerCursor(list, current, event.key);
        atRef.current = next;
        cursorRef.current(next);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const item = list[current];
        if (item && item.kind !== "locked") chooseRef.current(item);
      }
    };
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [buttonRef]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Tab") event.preventDefault();
  }

  if (typeof document === "undefined") return null;
  const rows = items.map((item, index) => ({ item, index }));
  const moduleRows = rows.filter((row) => row.item.kind === "open" || row.item.kind === "locked");
  const closeRow = rows.find((row) => row.item.kind === "close");
  function option(item: SplitPickerItem, index: number) {
    return (
      <button
        type="button"
        id={`page-split-opt-${item.id}`}
        role="option"
        aria-selected={index === at}
        data-testid={item.kind === "close" ? "page-split-close-extra" : "page-split-option"}
        data-module={item.id}
        tabIndex={-1}
        onMouseEnter={() => onCursor(index)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onChoose(item)}
        className={cn(
          "flex h-9 w-full items-center gap-2 whitespace-nowrap rounded-sm border-l-2 px-3 text-left text-sm",
          index === at ? "border-fg bg-raised font-medium" : "border-transparent",
        )}
      >
        {item.kind === "close" ? <X className="size-3.5 shrink-0" aria-hidden /> : null}
        {item.label}
      </button>
    );
  }
  function lockedRow(item: Extract<SplitPickerItem, { kind: "locked" }>) {
    return (
      <div
        role="option"
        aria-disabled="true"
        aria-selected={false}
        id={`page-split-opt-${item.id}`}
        data-testid="page-split-option-locked"
        data-module={item.id}
        title={notice?.text}
        className="flex h-9 w-full cursor-not-allowed items-center gap-2 whitespace-nowrap rounded-sm border-l-2 border-transparent px-3 text-left text-sm text-muted"
      >
        <Lock className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{item.label}</span>
        <span className="sr-only">Unavailable until this window is wider.</span>
      </div>
    );
  }
  return createPortal(
    <div
      ref={panelRef}
      id="page-split-picker"
      role="dialog"
      aria-label="Choose a module"
      aria-describedby={notice ? "page-split-limit-hint" : undefined}
      data-testid="page-split-picker"
      data-page-split-chrome=""
      className={cn(
        "fixed z-[80] flex max-w-[min(24rem,calc(100vw-1rem))] flex-col gap-1 overflow-hidden rounded-sm border border-border bg-surface p-1 text-sm text-fg shadow-lg",
        notice ? "w-[min(22rem,calc(100vw-1rem))]" : "w-max min-w-[14rem]",
      )}
      style={{
        left: place?.left ?? 0,
        top: place?.top ?? 0,
        maxHeight: place?.maxHeight ?? undefined,
        visibility: place ? "visible" : "hidden",
      }}
    >
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded="true"
        aria-controls="page-split-list"
        aria-activedescendant={activeId}
        aria-autocomplete="list"
        aria-label="Filter modules"
        data-testid="page-split-filter"
        value={query}
        placeholder="Type to filter"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        className="h-8 w-full min-w-0 rounded-sm border border-border bg-bg px-2 text-sm text-fg placeholder:text-subtle focus:border-border-strong"
      />
      {notice ? (
        <p
          id="page-split-limit-hint"
          data-testid="page-split-limit-hint"
          data-limit={notice.kind}
          className="flex items-start gap-2 px-2 py-1.5 text-sm leading-5 text-muted"
        >
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{notice.text}</span>
        </p>
      ) : null}
      {places.length > 0 ? (
        <div role="radiogroup" aria-label="Where the page opens" data-testid="page-split-places" className="grid gap-0.5">
          {places.map((place) => {
            const selected = place.id === placeId;
            return (
              <button
                key={place.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid="page-split-place"
                data-place={place.id}
                data-place-kind={place.kind}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPlace(place.id)}
                className={cn(
                  "flex h-9 w-full items-center gap-2 whitespace-nowrap rounded-sm border-l-2 px-3 text-left text-sm",
                  selected ? "border-fg bg-raised font-medium" : "border-transparent",
                )}
              >
                {placeIcon(place.kind)}
                <span className="min-w-0 flex-1 truncate">{place.label}</span>
                {selected ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
                {selected ? <span className="sr-only">Selected</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {blocked ? (
        <p data-testid="page-split-popup-blocked" className="px-2 py-1.5 text-sm leading-5 text-muted">
          The browser blocked the new window. Allow pop-ups for CROK.
        </p>
      ) : null}
      <div id="page-split-list" role="listbox" aria-label="Modules" className="flex min-h-0 flex-1 flex-col">
        <ul className="grid min-h-0 max-h-[min(16rem,calc(100dvh-10rem))] flex-1 gap-0.5 overflow-y-auto">
          {moduleRows.length === 0 ? (
            query.trim() ? <li className="px-3 py-2 text-sm text-muted">No matching module</li> : null
          ) : (
            moduleRows.map(({ item, index }) => (
              <li key={item.id} role="presentation">
                {item.kind === "locked" ? lockedRow(item) : option(item, index)}
              </li>
            ))
          )}
        </ul>
        {closeRow ? (
          <div className="shrink-0 border-t border-border pt-1">{option(closeRow.item, closeRow.index)}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

function readSplitWindowCache(userId: string): Record<string, SplitWindowPlace> {
  try {
    const raw = localStorage.getItem(splitWindowsStorageKey(userId));
    if (!raw) return {};
    return parseSplitWindowPlaces(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeSplitWindowCache(userId: string, places: Record<string, SplitWindowPlace>) {
  try {
    localStorage.setItem(splitWindowsStorageKey(userId), JSON.stringify(places));
  } catch {
    /* private mode: the server copy still saves when the next open lands */
  }
}

/** Cached placement first. The server copy fills in behind it. */
function useSplitWindows(): {
  places: Record<string, SplitWindowPlace>;
  remember: (moduleId: string, place: SplitWindowPlace) => void;
} {
  const { user } = useCurrentUserState();
  const userId = user?.id ?? "";
  const [places, setPlaces] = useState<Record<string, SplitWindowPlace>>({});

  useLayoutEffect(() => {
    if (!userId) return;
    setPlaces(readSplitWindowCache(userId));
    let cancel = false;
    void getSplitWindows()
      .then((next) => {
        if (cancel) return;
        setPlaces((prev) => {
          const merged = mergeSplitWindowPlaces(prev, next);
          writeSplitWindowCache(userId, merged);
          return merged;
        });
      })
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [userId]);

  const remember = useCallback(
    (moduleId: string, place: SplitWindowPlace) => {
      setPlaces((prev) => {
        const next = rememberSplitWindowPlace(prev, moduleId, place);
        if (userId) writeSplitWindowCache(userId, next);
        void saveSplitWindows({ data: { places: next } })
          .then((saved) => {
            setPlaces((current) => {
              const merged = mergeSplitWindowPlaces(current, saved);
              if (userId) writeSplitWindowCache(userId, merged);
              return merged;
            });
          })
          .catch(() => {});
        return next;
      });
    },
    [userId],
  );

  return { places, remember };
}

type ScreenLike = {
  label?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  isPrimary?: boolean;
};

type ScreenDetailsLike = { currentScreen: ScreenLike; screens: ScreenLike[] };

function screenDetailsFn(): (() => Promise<ScreenDetailsLike>) | null {
  if (typeof window === "undefined") return null;
  const fn = (window as Window & { getScreenDetails?: () => Promise<ScreenDetailsLike> }).getScreenDetails;
  return typeof fn === "function" ? fn.bind(window) : null;
}

function sameScreen(a: ScreenLike, b: ScreenLike): boolean {
  return a === b || (a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
}

function toScreenInputs(details: ScreenDetailsLike): SplitScreenInput[] {
  const current = details.currentScreen;
  return details.screens.map((screen) => ({
    label: typeof screen.label === "string" ? screen.label : "",
    left: screen.left,
    top: screen.top,
    width: screen.width,
    height: screen.height,
    availLeft: screen.availLeft,
    availTop: screen.availTop,
    availWidth: screen.availWidth,
    availHeight: screen.availHeight,
    isPrimary: screen.isPrimary === true,
    isCurrent: sameScreen(screen, current),
  }));
}

export function PageSplitControls({
  api,
  modules,
  pathname,
  searchStr,
  pane,
}: {
  api: PageSplitApi;
  modules: readonly HeaderModule[];
  pathname: string;
  searchStr: string;
  /** Pane this button belongs to. 0 is the main page. Omit it on the header control. */
  pane?: number;
}) {
  const { usage, remember } = useSplitUsage();
  const windows = useSplitWindows();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [pinned, setPinned] = useState<SplitChoice[] | null>(null);
  const [placeId, setPlaceId] = useState("pane");
  const [blocked, setBlocked] = useState(false);
  const [screenOffers, setScreenOffers] = useState<SplitScreenOffer[] | null>(null);
  const [screenApi, setScreenApi] = useState(() => screenDetailsFn() != null);
  const choices = useMemo(
    () =>
      sortSplitChoices(
        splitModuleChoices(
          modules.map((mod) => ({
            id: mod.id,
            label: moduleTitle(mod),
            path: moduleSplitPath(mod),
            open: mod.open,
            locked: mod.locked,
          })),
          pagePath(pathname, searchStr),
        ),
        usage,
      ),
    [modules, pathname, searchStr, usage],
  );
  const placeChoices = splitPlaceChoices({
    canAdd: api.canAdd,
    screenApi,
    screens: screenOffers,
  });
  const external = placeChoices.some((row) => row.id === placeId && (row.kind === "window" || row.kind === "screen"));
  const items = splitPickerItems({
    choices: pinned ?? choices,
    query,
    canAdd: api.canAdd || external,
    extrasOpen: api.enabled,
    lockChoices: !external && api.limitNotice?.kind === "widen",
  });
  const onPane = pane != null;
  const paneCount = api.panes.length + 1;

  const close = useCallback(() => {
    setOpen(false);
    setPinned(null);
    setQuery("");
    setBlocked(false);
    setPlaceId("pane");
    buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!api.available || api.embed) close();
  }, [api.available, api.embed, close]);

  useEffect(() => {
    if (!open) return;
    const fn = screenDetailsFn();
    setScreenApi(fn != null);
    if (!fn) {
      setScreenOffers([]);
      return;
    }
    let cancel = false;
    void (async () => {
      try {
        const perm = await navigator.permissions.query({ name: "window-management" as PermissionName });
        if (cancel || perm.state !== "granted") return;
        const details = await fn();
        if (cancel) return;
        setScreenOffers(splitScreenOffers(toScreenInputs(details)));
      } catch {
        /* permission is still a prompt: the Open on another screen row asks */
      }
    })();
    return () => {
      cancel = true;
    };
  }, [open]);

  function openOut(moduleId: string, path: string, offer: SplitScreenOffer | null): boolean {
    const href = splitPopupHref(path);
    if (!href) return false;
    const remembered = windows.places[moduleId];
    const box = offer
      ? { left: offer.left, top: offer.top, width: offer.width, height: offer.height }
      : splitWindowBoxFor(remembered?.mode === "window" ? remembered : null, splitModuleWindowSize(moduleId));
    const result = openSplitModuleWindow({
      href,
      name: splitWindowName(moduleId),
      features: splitWindowFeatureList(box),
      open: (next, name, features) => window.open(next, name, features),
    });
    if (result === "blocked") {
      setBlocked(true);
      return false;
    }
    if (result !== "opened") return false;
    windows.remember(moduleId, {
      mode: offer ? "screen" : "window",
      label: offer?.name ?? "",
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      at: Date.now(),
    });
    return true;
  }

  function choose(item: SplitPickerItem) {
    const action = splitPickerAction(item);
    if (action.type === "cancel") return;
    if (action.type === "close") {
      close();
      api.closeExtras();
      return;
    }
    const place = placeChoices.find((row) => row.id === placeId) ?? placeChoices.find((row) => row.kind === "pane");
    if (!place || place.kind === "ask") return;
    if (place.kind === "pane") {
      if (api.addPath(action.path, pane)) {
        remember(action.id);
        close();
      }
      return;
    }
    const offer = place.kind === "screen" ? (screenOffers ?? []).find((row) => row.id === place.id) ?? null : null;
    if (place.kind === "screen" && !offer) return;
    if (openOut(action.id, action.path, offer)) {
      remember(action.id);
      close();
    }
  }

  async function onPlace(id: string) {
    setBlocked(false);
    if (id !== "ask") {
      setPlaceId(id);
      return;
    }
    const fn = screenDetailsFn();
    if (!fn) {
      setScreenApi(false);
      setScreenOffers([]);
      setPlaceId("window");
      return;
    }
    try {
      const details = await fn();
      const offers = splitScreenOffers(toScreenInputs(details));
      setScreenOffers(offers);
      setPlaceId(offers[0]?.id ?? "window");
    } catch {
      setScreenOffers([]);
      setPlaceId("window");
    }
  }

  if (api.embed || !api.available) return null;
  if (!onPane && api.shown) return null;
  if (onPane && !splitControlOnPane(paneCount, pane, api.canAdd)) return null;
  const title = api.limitNotice
    ? api.limitNotice.text
    : !api.enabled
      ? "Choose a module for the next page"
      : api.canAdd
        ? "Choose a module for another page"
        : "Close extra pages";
  const paneName = pane === 0 ? "main" : pane != null ? String(pane) : undefined;
  return (
    <div className="flex items-center" data-page-split-chrome="">
      <button
        ref={buttonRef}
        type="button"
        data-help="page-split"
        data-testid={onPane ? "page-split-pane-toggle" : "page-split-toggle"}
        data-pane={paneName}
        aria-pressed={api.enabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "page-split-picker" : undefined}
        title={title}
        className={cn(
          "glass-card inline-flex items-center gap-1.5 rounded-full border border-border",
          onPane ? "h-6 px-2 text-xs" : "h-9 px-3 text-sm",
          api.enabled ? "border-fg font-medium text-fg" : "text-muted hover:text-fg",
        )}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          if (!api.canAdd && !api.enabled && !onPane) return;
          const details = screenDetailsFn();
          setScreenApi(details != null);
          setScreenOffers(details ? null : []);
          setPinned(modules.length > 0 ? choices : null);
          setQuery("");
          setCursor(0);
          setBlocked(false);
          setPlaceId("pane");
          setOpen(true);
        }}
      >
        <Columns2 className={onPane ? "size-3" : "size-3.5"} aria-hidden />
        Split
      </button>
      {open ? (
        <SplitModulePicker
          buttonRef={buttonRef}
          items={items}
          query={query}
          cursor={cursor}
          notice={api.limitNotice}
          places={placeChoices}
          placeId={placeId}
          blocked={blocked}
          onQuery={(next) => {
            setQuery(next);
            setCursor(0);
          }}
          onCursor={setCursor}
          onChoose={choose}
          onPlace={(id) => {
            void onPlace(id);
          }}
          onClose={close}
        />
      ) : null}
    </div>
  );
}

function paneStyle(percent: number): CSSProperties {
  return { flexGrow: percent, flexShrink: 1, flexBasis: 0, minWidth: 0, width: 0 };
}

const paneButtonClass =
  "glass-card inline-flex h-6 w-6 items-center justify-center rounded-full border border-border text-muted hover:text-fg";

function SplitFrameSlot({
  id,
  role,
  index,
  title,
}: {
  id: string;
  role: "main" | "extra";
  index?: number;
  title: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    const rec = frames.get(id);
    if (!slot || !rec) return;
    rec.node.title = title;
    rec.node.dataset.splitRole = role;
    if (role === "extra" && index != null) rec.node.dataset.splitIndex = String(index);
    else delete rec.node.dataset.splitIndex;
    const stop = bindFrameBox(slot, (box) => {
      const current = frames.get(id);
      if (!current) return;
      if (box.hidden) {
        hideFrame(current.node);
        return;
      }
      delete current.node.dataset.splitHidden;
      applyFrameBox(current.node, box);
    });
    return () => {
      stop();
      const current = frames.get(id);
      if (!current) return;
      hideFrame(current.node);
    };
  }, [id, role, index, title]);
  return <div ref={ref} className="flex min-h-0 min-w-0 flex-1 flex-col" />;
}

type SplitDragState = { from: number; over: number | null; moved: boolean; x: number; y: number };

function PaneHeader({
  pane,
  slot,
  pinned,
  dragging,
  onClose,
  onTogglePin,
  onGripDown,
  onGripMove,
  onGripUp,
  onGripCancel,
  onStep,
  onMenu,
  split,
}: {
  pane: string;
  slot: number;
  pinned: boolean;
  dragging: boolean;
  onClose: () => void;
  onTogglePin: () => void;
  onGripDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onGripMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onGripUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onGripCancel: () => void;
  onStep: (step: -1 | 1) => void;
  onMenu: (point: MenuPoint) => void;
  split?: ReactNode;
}) {
  const gripLabel = pinned
    ? "Pinned. Unpin this page to move it."
    : "Drag to move this page. Left and right arrow keys move it one place.";
  return (
    <div
      role="toolbar"
      aria-label="Page actions"
      data-page-split-chrome=""
      data-testid="page-split-pane-header"
      data-pane={pane}
      data-slot={slot}
      className="flex h-7 shrink-0 items-center justify-end gap-1 border-b border-border px-1 outline-none"
      {...menuRowHandlers(onMenu)}
    >
      <button
        type="button"
        data-testid="page-split-grip"
        data-pane={pane}
        aria-label={gripLabel}
        aria-disabled={pinned || undefined}
        aria-grabbed={dragging || undefined}
        title={gripLabel}
        className={cn(
          paneButtonClass,
          "mr-auto touch-none select-none",
          pinned ? "cursor-not-allowed opacity-40" : dragging ? "cursor-grabbing" : "cursor-grab",
        )}
        onPointerDown={onGripDown}
        onPointerMove={onGripMove}
        onPointerUp={onGripUp}
        onPointerCancel={onGripCancel}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            onStep(-1);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            onStep(1);
          } else if (event.key === "Escape" && dragging) {
            onGripCancel();
          }
        }}
      >
        <GripVertical className="size-3.5" aria-hidden />
      </button>
      {split}
      <button
        type="button"
        data-testid="page-split-pin"
        data-pane={pane}
        aria-pressed={pinned}
        aria-label={pinned ? "Unpin this page" : "Pin this page in place"}
        title={pinned ? "Unpin this page" : "Pin this page in place"}
        className={cn(paneButtonClass, pinned && "text-accent")}
        onClick={onTogglePin}
      >
        {pinned ? <PinOff className="size-3.5" aria-hidden /> : <Pin className="size-3.5" aria-hidden />}
      </button>
      <button
        type="button"
        data-testid="page-split-close"
        data-pane={pane}
        aria-label="Close this page"
        title="Close this page"
        className={paneButtonClass}
        onClick={onClose}
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

export function PageSplitRow({
  api,
  fill,
  modules,
  pathname,
  searchStr,
  children,
}: {
  api: PageSplitApi;
  fill?: boolean;
  modules?: readonly HeaderModule[];
  pathname?: string;
  searchStr?: string;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; pane: "main" | number } | null>(null);
  const [drag, setDrag] = useState<SplitDragState | null>(null);
  const dragRef = useRef<SplitDragState | null>(null);
  const multi = api.panes.length > 0;
  const active = Boolean(api.adoptedMain) || (api.shown && multi);
  const columnCount = api.panes.length + 1;
  const slotBoxes = (): DOMRect[] =>
    Array.from(api.rowRef.current?.querySelectorAll<HTMLElement>(":scope > [data-split-slot]") ?? []).map((el) =>
      el.getBoundingClientRect(),
    );
  const slotOf = (event: ReactPointerEvent<HTMLElement>): number | null =>
    splitSlotAtX(slotBoxes(), event.clientX);
  const writeDrag = (next: SplitDragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };
  const gripHandlers = (slot: number) => ({
    onGripDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || api.pins[slot]) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      writeDrag({ from: slot, over: null, moved: false, x: event.clientX, y: event.clientY });
    },
    onGripMove: (event: ReactPointerEvent<HTMLButtonElement>) => {
      const held = dragRef.current;
      if (!held || held.from !== slot) return;
      const moved = held.moved || Math.abs(event.clientX - held.x) + Math.abs(event.clientY - held.y) > 6;
      if (!moved) return;
      const over = slotOf(event);
      if (held.moved && held.over === over) return;
      writeDrag({ ...held, moved: true, over });
    },
    onGripUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
      const held = dragRef.current;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      writeDrag(null);
      if (!held || held.from !== slot || !held.moved) return;
      const over = slotOf(event);
      if (over != null && over !== slot) api.moveSlots(slot, over);
    },
    onGripCancel: () => writeDrag(null),
    onStep: (step: -1 | 1) => {
      api.stepSlot(slot, step);
    },
  });
  const dropBox = drag?.moved && drag.over != null ? slotBoxes()[drag.over] : undefined;
  const dropRefused = drag?.over != null && (api.pins[drag.over] === true || drag.over === drag.from);
  const widths = api.widths.length === columnCount ? api.widths : equalSplitWidths(columnCount);
  const menuSlot = menu ? (menu.pane === "main" ? 0 : menu.pane + 1) : 0;
  const menuPinned = api.pins[menuSlot] === true;
  const menuItems: ContextMenuItem[] = menu
    ? [
        {
          id: "move-left",
          label: "Move left",
          testId: "page-split-menu-move-left",
          icon: <ArrowLeft className="size-3.5 shrink-0" aria-hidden />,
          hidden: splitStepTarget(api.pins, columnCount, menuSlot, -1) == null,
          onSelect: () => api.stepSlot(menuSlot, -1),
        },
        {
          id: "move-right",
          label: "Move right",
          testId: "page-split-menu-move-right",
          icon: <ArrowRight className="size-3.5 shrink-0" aria-hidden />,
          hidden: splitStepTarget(api.pins, columnCount, menuSlot, 1) == null,
          onSelect: () => api.stepSlot(menuSlot, 1),
        },
        {
          id: "pin",
          label: menuPinned ? "Unpin this page" : "Pin this page in place",
          testId: "page-split-menu-pin",
          icon: menuPinned ? <PinOff className="size-3.5 shrink-0" aria-hidden /> : <Pin className="size-3.5 shrink-0" aria-hidden />,
          onSelect: () => api.togglePin(menuSlot),
        },
        {
          separator: true,
          id: "close-this",
          label: "Close this page",
          testId: "page-split-menu-close",
          icon: <X className="size-3.5 shrink-0" aria-hidden />,
          onSelect: () => {
            if (menu.pane === "main") api.closeMain();
            else api.closePane(menu.pane);
          },
        },
        {
          id: "close-extras",
          label: "Close extra pages",
          testId: "page-split-menu-close-extra",
          icon: <PanelRightClose className="size-3.5 shrink-0" aria-hidden />,
          onSelect: () => api.closeExtras(),
        },
      ]
    : [];
  return (
    <div
      ref={api.rowRef}
      data-page-split-row=""
      className={active ? "flex min-h-0 min-w-0 flex-1 overflow-hidden" : undefined}
      style={active ? undefined : { display: "contents" }}
    >
      <div
        data-split-slot="0"
        className={active ? "flex min-h-0 min-w-0 flex-col overflow-hidden" : undefined}
        style={active ? paneStyle(widths[0] ?? 50) : { display: "contents" }}
      >
        <PaneFrame
          pane="main"
          portal={active && !api.adoptedMain}
          passthrough={!active}
          className={active ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : undefined}
        >
        <div data-page-split-chrome="" style={active && multi ? undefined : { display: "none" }}>
        {active && multi ? (
          <PaneHeader
            pane="main"
            slot={0}
            pinned={api.pins[0] === true}
            dragging={drag?.from === 0 && drag.moved}
            onClose={() => api.closeMain()}
            onTogglePin={() => api.togglePin(0)}
            {...gripHandlers(0)}
            onMenu={(point) => setMenu({ x: point.clientX, y: point.clientY, pane: "main" })}
            split={
              modules && pathname != null && searchStr != null ? (
                <PageSplitControls api={api} modules={modules} pathname={pathname} searchStr={searchStr} pane={0} />
              ) : null
            }
          />
        ) : null}
        </div>
        <div
          data-split-main-body=""
          data-split-main-frame={api.adoptedMain ? "1" : undefined}
          className={
            active
              ? cn(
                  "flex min-h-0 min-w-0 flex-1 flex-col",
                  api.adoptedMain || fill ? "overflow-hidden" : "overflow-y-auto overflow-x-hidden",
                )
              : undefined
          }
          style={active ? undefined : { display: "contents" }}
        >
          {api.adoptedMain ? <SplitFrameSlot id={api.adoptedMain.id} role="main" title="Main page" /> : children}
        </div>
        </PaneFrame>
      </div>
      {active
        ? api.panes.map((pane, index) => (
        <Fragment key={pane.id}>
          <PageSplitDivider index={index} widths={widths} rowRef={api.rowRef} onChange={api.setWidths} />
          <div data-split-slot={index + 1} className="flex min-h-0 min-w-0 flex-col overflow-hidden" style={paneStyle(widths[index + 1] ?? 50)}>
            <PaneFrame pane={String(index)} portal={false} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <PaneHeader
              pane={String(index)}
              slot={index + 1}
              pinned={api.pins[index + 1] === true}
              dragging={drag?.from === index + 1 && drag.moved}
              onClose={() => api.closePane(index)}
              onTogglePin={() => api.togglePin(index + 1)}
              {...gripHandlers(index + 1)}
              onMenu={(point) => setMenu({ x: point.clientX, y: point.clientY, pane: index })}
              split={
                modules && pathname != null && searchStr != null ? (
                  <PageSplitControls api={api} modules={modules} pathname={pathname} searchStr={searchStr} pane={index + 1} />
                ) : null
              }
            />
            <SplitFrameSlot id={pane.id} role="extra" index={index} title={`Split page ${index + 2}`} />
            </PaneFrame>
          </div>
        </Fragment>
      ))
        : null}
      {active && menu ? (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} testId="page-split-menu" onClose={() => setMenu(null)} />
      ) : null}
      {dropBox && drag && typeof document !== "undefined"
        ? createPortal(
            <div
              aria-hidden
              data-testid="page-split-drop"
              data-refused={dropRefused ? "1" : undefined}
              className={cn(
                "pointer-events-none fixed z-[60] flex items-start justify-center rounded-sm border-2 bg-bg/20",
                dropRefused ? "border-dashed border-danger/70" : "border-accent",
              )}
              style={{ left: dropBox.left, top: dropBox.top, width: dropBox.width, height: dropBox.height }}
            >
              <span className="mt-9 rounded bg-bg/90 px-2 py-1 text-xs font-medium text-fg shadow">
                {drag.over === drag.from
                  ? "Drop on another page"
                  : api.pins[drag.over!] === true
                    ? "Pinned. Cannot swap here"
                    : "Swap places here"}
              </span>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export function PageSplitDivider({
  index,
  widths,
  rowRef,
  onChange,
}: {
  index: number;
  widths: number[];
  rowRef: RefObject<HTMLDivElement | null>;
  onChange: (next: number[]) => void;
}) {
  const drag = useRef<number[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const percent = widths[index] ?? 0;

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = widths.slice();
    setDragging(true);
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start) return;
    const row = rowRef.current;
    if (!row) return;
    const box = row.getBoundingClientRect();
    onChange(widthsFromDivider(start, index, event.clientX, box.left, box.width));
  }
  function end(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  useEffect(() => {
    if (!dragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [dragging]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize pages"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      data-testid="page-split-divider"
      data-divider={index}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => {
        const width = rowRef.current?.clientWidth ?? 0;
        onChange(clampSplitWidths(equalSplitWidths(widths.length), width));
      }}
      onKeyDown={(event) => {
        const width = rowRef.current?.clientWidth ?? 0;
        const next = splitWidthStep(event.key, event.shiftKey, widths, index, width);
        if (next == null) return;
        event.preventDefault();
        onChange(next);
      }}
      className="group relative w-3 shrink-0 cursor-col-resize touch-none select-none outline-none"
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 rounded-full bg-border",
          "group-hover:w-[3px] group-hover:bg-muted group-focus-visible:w-[3px] group-focus-visible:bg-primary",
          dragging && "w-[3px] bg-primary",
        )}
      />
    </div>
  );
}

/** Right pane chrome: the page, its save slot, and its own scroll. No second menu. */
export function EmbedShell({
  fill,
  pathname,
  screenNo,
  showFinder,
  children,
}: {
  fill?: boolean;
  pathname: string;
  screenNo?: number;
  showFinder: boolean;
  children: ReactNode;
}) {
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () => {
      document.documentElement.style.setProperty("--app-header", `${el.getBoundingClientRect().height}px`);
    };
    apply();
    const watch = new ResizeObserver(apply);
    watch.observe(el);
    return () => {
      watch.disconnect();
      document.documentElement.style.removeProperty("--app-header");
    };
  }, [pathname, showFinder]);

  return (
    <PaneFrame pane="embed" className="crok-embed-pane flex h-dvh min-h-0 flex-col overflow-hidden bg-bg">
      <ThemeRoot lockGraphite={pathname === "/"} />
      <header ref={headerRef} className="@container/topbar glass-bar no-print z-30 w-full shrink-0 border-b border-border">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 sm:px-4 @min-[80rem]/topbar:flex-nowrap">
          <div id="estimate-identity-host" className="min-w-0 max-w-full flex-1 basis-full empty:hidden @min-[80rem]/topbar:basis-0" />
          <div className="ml-auto flex shrink-0 items-center gap-2 empty:hidden">
            <div id="estimate-revisions-desktop" className="flex shrink-0 items-center gap-1 empty:hidden" />
            <div id="estimate-save-desktop" className="flex shrink-0 items-center empty:hidden" />
          </div>
        </div>
        <div id="estimate-tabs-host" className="min-w-0 empty:hidden px-3 sm:px-4" />
        {showFinder ? (
          <div className="px-3 py-2 sm:px-4">
            <EstimateFinder />
          </div>
        ) : null}
      </header>
      <main
        className={cn(
          "min-h-0 w-full min-w-0 flex-1 px-3 sm:px-4",
          fill ? "app-main-fill flex flex-col overflow-hidden py-2" : "overflow-y-auto overflow-x-hidden py-4 sm:py-6",
        )}
      >
        {children}
      </main>
      {screenNo != null ? (
        <footer className="no-print flex shrink-0 justify-end px-3 pb-1 sm:px-4">
          <span className="font-mono text-[10px] leading-none text-subtle/70">S-{screenNo}</span>
        </footer>
      ) : null}
    </PaneFrame>
  );
}
