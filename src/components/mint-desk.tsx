import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Lock, LogOut, Menu, Monitor, Search, TriangleAlert, UserRound } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { BannerBar } from "@/components/banner-bar";
import { MfgBellItems, useMfgNotices } from "@/components/mfg-notices";
import { isModuleNotFound } from "@/lib/module-gate";
import { openCommandBar } from "@/components/command-bar";
import { ModuleGlyph } from "@/components/module-glyph";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useClientNow } from "@/components/use-client-now";
import { signOut } from "@/lib/auth/client";
import { cn } from "@/lib/cn";
import { formatLocalTime, localCalendarDay } from "@/lib/clock-time";
import { deskPopouts, subscribeDeskPopouts, type DeskPopout } from "@/lib/desktop-popouts";
import { setDesktopPrefs } from "@/lib/desktop-prefs";
import {
  CHORD_IDLE,
  LAUNCHER_COLS,
  LAUNCHER_MAX,
  LAUNCHER_ROWS,
  WORKSPACE_MAX,
  addLauncher,
  addWorkspace,
  buildDeskWindows,
  captureWorkspaceLayout,
  cycleWindowId,
  desktopKeyStep,
  mintCatalog,
  moveLauncher,
  removeLauncher,
  removeWorkspace,
  renameLauncher,
  renameWorkspace,
  sameWorkspaceLayouts,
  stepWorkspaceId,
  toggleFavorite,
  visibleLaunchers,
  windowMenuEntries,
  windowPointerAction,
  withWorkspaceLayout,
  workspaceHref,
  type DeskLauncher,
  type DeskWindow,
  type DeskWorkspace,
  type WindowMenuEntry,
} from "@/lib/desktop-style";
import { isTimeZone } from "@/lib/home-layout";
import { MFA_STORE_KEY, removeStored } from "@/lib/legacy-keys";
import { mfaClear } from "@/lib/mfa";
import { APP_MODULES, moduleForPath, moduleTitle } from "@/lib/modules";
import { moduleBlurb, typingTarget, type HeaderModule, type NavPage } from "@/lib/nav-rail";
import { MintSidebarMenu, useMintInlineMenu } from "@/components/mint-sidebar-menu";
import { mintSidebarRows, mintSidebarVisibleRows } from "@/lib/mint-sidebar-menu";
import { MINT_MENU_GROUPS } from "@/lib/nav-menu";
import { moduleSplitPath, readSplitParams } from "@/lib/page-split-core";
import { mfaHrefFor } from "@/lib/post-sign-in";
import {
  NOTICE_ROTATE_MS,
  SHELL_NOTICE_POLL_MS,
  fetchShellNotices,
  inTimesheetHours,
  shellNoticeItems,
  stepNoticeIndex,
} from "@/lib/shell-notices";
import { getBannerStrip } from "@/lib/banners";
import { formatOfficeClock } from "@/lib/time-zones";
import { ContextMenu, menuRowHandlers } from "@/components/ui/context-menu";
import { closeWindowsPopup, focusWindowsPopup, watchWindowsDesk, windowsDeskState } from "@/lib/windows-popup";


function pageMeta(path: string, allowed: ReadonlySet<string>): { title: string; moduleId: string | null } {
  const chrome = moduleForPath((path.split("?")[0] || "/").replace(/\/+$/, "") || "/");
  if (chrome === "keep") return { title: "Page", moduleId: null };
  const mod = APP_MODULES.find((item) => item.id === chrome);
  return { title: mod ? moduleTitle(mod) : "Page", moduleId: allowed.has(chrome) ? chrome : null };
}

const LAUNCHER_CELL = "5.5rem";

/** Desk shown while pages are minimized. Icons are pages this person picked. */
export function MintDesktop({
  launchers,
  labelFor,
  onOpen,
  onRename,
  onRemove,
  onMove,
}: {
  launchers: readonly DeskLauncher[];
  labelFor: (launcher: DeskLauncher) => string;
  onOpen: (launcher: DeskLauncher) => void;
  onRename: (launcher: DeskLauncher) => void;
  onRemove: (launcher: DeskLauncher) => void;
  onMove: (id: string, col: number, row: number) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const dragged = useRef(false);
  const chosen = launchers.find((item) => item.id === menu?.id) ?? null;
  return (
    <div data-testid="mint-desktop" className="relative min-h-0 flex-1 overflow-hidden bg-bg text-fg">
      <p className="px-4 pt-3 text-sm text-muted">Desktop</p>
      <div
        data-testid="mint-launcher-grid"
        data-launcher-rows={LAUNCHER_ROWS}
        className="grid gap-2 p-3"
        style={{ gridTemplateColumns: `repeat(${LAUNCHER_COLS}, ${LAUNCHER_CELL})`, gridAutoRows: LAUNCHER_CELL }}
      >
        {launchers.map((launcher) => {
          const label = labelFor(launcher);
          return (
            <button
              key={launcher.id}
              type="button"
              data-testid="mint-launcher"
              data-module={launcher.moduleId}
              aria-label={label}
              title={`${label}. Drag to move.`}
              style={{ gridColumn: launcher.col + 1, gridRow: launcher.row + 1 }}
              className="flex h-full w-full flex-col items-center justify-center gap-1 rounded-sm border border-transparent px-1 text-fg hover:border-border hover:bg-raised"
              {...menuRowHandlers((point) => setMenu({ x: point.clientX, y: point.clientY, id: launcher.id }))}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const node = event.currentTarget;
                const startX = event.clientX;
                const startY = event.clientY;
                const startCol = launcher.col;
                const startRow = launcher.row;
                dragged.current = false;
                node.setPointerCapture(event.pointerId);
                const move = (pointer: PointerEvent) => {
                  if (Math.hypot(pointer.clientX - startX, pointer.clientY - startY) > 6) dragged.current = true;
                };
                const up = (pointer: PointerEvent) => {
                  node.removeEventListener("pointermove", move);
                  node.removeEventListener("pointerup", up);
                  if (!dragged.current) return;
                  const col = startCol + Math.round((pointer.clientX - startX) / 88);
                  const row = startRow + Math.round((pointer.clientY - startY) / 88);
                  onMove(launcher.id, col, row);
                };
                node.addEventListener("pointermove", move);
                node.addEventListener("pointerup", up);
              }}
              onClick={() => {
                if (dragged.current) {
                  dragged.current = false;
                  return;
                }
                onOpen(launcher);
              }}
            >
              <ModuleGlyph id={launcher.moduleId} className="size-6" />
              <span className="w-full truncate text-center text-xs">{label}</span>
            </button>
          );
        })}
      </div>
      {launchers.length === 0 ? (
        <p className="px-4 text-sm text-muted">Right-click a page in Menu and choose Add to desktop.</p>
      ) : null}
      {chosen && menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          testId="mint-launcher-menu"
          onClose={() => setMenu(null)}
          items={[
            { id: "open", label: "Open", onSelect: () => onOpen(chosen) },
            { id: "rename", label: "Rename", onSelect: () => onRename(chosen) },
            { id: "remove", label: "Remove", onSelect: () => onRemove(chosen) },
          ]}
        />
      ) : null}
    </div>
  );
}

export function MintDesk({
  modules,
  pins = [],
  activeId = null,
  pagesByModule = {},
  modulesReady = true,
  onOpenPage,
  pathname,
  searchStr,
  fullName,
  office,
  zone,
  favorites,
  workspaces,
  activeWorkspace,
  launchers,
  panes,
  focusedIndex,
  showDesktop,
  pendingApprovals,
  windowsShown = false,
  allowPage,
  onShowDesktop,
  onFocusMain,
  onFocusPane,
  onClosePane,
  onMove,
}: {
  modules: readonly HeaderModule[];
  /** Classic sidebar pins, active module, and sub-pages: the Mint menu shows the same list. */
  pins?: readonly string[];
  activeId?: string | null;
  pagesByModule?: Record<string, NavPage[]>;
  modulesReady?: boolean;
  onOpenPage?: (page: NavPage) => void;
  pathname: string;
  searchStr: string;
  fullName: string;
  office: string;
  zone: string;
  favorites: readonly string[];
  workspaces: readonly DeskWorkspace[];
  activeWorkspace: string;
  launchers: readonly DeskLauncher[];
  panes: readonly { path: string }[];
  focusedIndex: number | null;
  showDesktop: boolean;
  pendingApprovals: number;
  windowsShown?: boolean;
  allowPage?: (page: { id: string; path: string; screenNo?: number; moduleId: string }) => boolean;
  onShowDesktop: (next: boolean) => void;
  onFocusMain: () => void;
  onFocusPane: (index: number) => void;
  onClosePane: (index: number) => void;
  onMove: (from: "main" | number, to: "main" | number) => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const panelRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [windowMenu, setWindowMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [popFocus, setPopFocus] = useState<string | null>(null);
  const [registered, setRegistered] = useState<DeskPopout[]>([]);
  const [wins, setWins] = useState({ opened: false, closed: true });
  const [busy, setBusy] = useState<"out" | "lock" | null>(null);
  const now = useClientNow(30_000);
  const hash = useRouterState({ select: (state) => state.location.hash });
  const showDesktopRef = useRef(showDesktop);
  const onShowDesktopRef = useRef(onShowDesktop);
  showDesktopRef.current = showDesktop;
  onShowDesktopRef.current = onShowDesktop;
  const [itemMenu, setItemMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [rename, setRename] = useState<{ kind: "workspace" | "launcher"; id: string; name: string } | null>(null);
  const snapGen = useRef(0);
  const saveGen = useRef(0);
  const switchRef = useRef<(id: string) => void>(() => {});
  const layoutRef = useRef({ pathname, searchStr, hash, panes, focusedIndex, showDesktop, workspaces, activeWorkspace });
  layoutRef.current = { pathname, searchStr, hash, panes, focusedIndex, showDesktop, workspaces, activeWorkspace };

  useLayoutEffect(() => {
    const root = document.documentElement;
    const node = panelRef.current;
    const apply = () => {
      const height = node?.getBoundingClientRect().height ?? 0;
      root.style.setProperty("--mint-panel", `${height > 0 ? Math.round(height) : 0}px`);
    };
    apply();
    const watch = node && typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    if (node) watch?.observe(node);
    return () => {
      watch?.disconnect();
      root.style.setProperty("--mint-panel", "0px");
    };
  }, []);

  useEffect(() => subscribeDeskPopouts(() => setRegistered(deskPopouts())), []);
  useEffect(() => {
    setWins(windowsDeskState());
    return watchWindowsDesk(() => setWins(windowsDeskState()));
  }, []);

  const inputs = useMemo(
    () =>
      modules.map((mod) => ({
        id: mod.id,
        label: moduleTitle(mod),
        path: moduleSplitPath(mod),
        open: mod.open,
        locked: mod.locked,
        status: mod.status,
        blurb: moduleBlurb(mod),
        summary: (mod as { summary?: string }).summary ?? "",
      })),
    [modules],
  );
  const allowed = useMemo(() => {
    const open = mintCatalog({ modules: inputs, groups: MINT_MENU_GROUPS, query: "", windowsShown, allowPage });
    return new Set(open.items.map((item) => item.id));
  }, [inputs, windowsShown, allowPage]);
  const sidebarRows = useMemo(
    () => mintSidebarRows({ modules, pins, activeId, pagesByModule }),
    [modules, pins, activeId, pagesByModule],
  );
  const [menuExpanded, setMenuExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [menuFlyout, setMenuFlyout] = useState<string | null>(null);
  const menuInline = useMintInlineMenu();
  const menuRows = useMemo(
    () => mintSidebarVisibleRows(sidebarRows, query, menuInline ? menuExpanded : new Set<string>()),
    [sidebarRows, query, menuExpanded, menuInline],
  );
  const menuCursor = menuRows.length ? ((cursor % menuRows.length) + menuRows.length) % menuRows.length : 0;

  const popouts = useMemo(() => {
    const list = registered.map((pop) => ({ id: pop.id, title: pop.title }));
    if (wins.opened && !wins.closed && !list.some((pop) => pop.id === "windows")) {
      list.push({ id: "windows", title: "Windows" });
    }
    return list;
  }, [registered, wins]);

  const main = pageMeta(`${pathname}${searchStr}`, allowed);
  const windows = useMemo(
    () =>
      buildDeskWindows({
        main,
        panes: panes.map((pane) => pageMeta(pane.path, allowed)),
        popouts,
      }),
    [main, panes, popouts, allowed],
  );
  const focusedId =
    popFocus && windows.some((win) => win.id === popFocus)
      ? popFocus
      : focusedIndex != null
        ? `pane-${focusedIndex}`
        : "main";

  const windowsRef = useRef(windows);
  const focusedRef = useRef(focusedId);
  windowsRef.current = windows;
  focusedRef.current = focusedId;

  function launch(path: string, page?: NavPage) {
    setMenuOpen(false);
    setQuery("");
    onShowDesktop(false);
    if (page) onOpenPage?.(page);
    router.history.push(path);
  }

  function focusWindow(win: DeskWindow) {
    onShowDesktop(false);
    if (win.kind === "page") {
      setPopFocus(null);
      onFocusMain();
      return;
    }
    if (win.kind === "pane" && win.paneIndex != null) {
      setPopFocus(null);
      onFocusPane(win.paneIndex);
      return;
    }
    setPopFocus(win.id);
    const id = win.id.slice(4);
    const found = registered.find((pop) => pop.id === id);
    if (found) found.focus();
    else if (id === "windows") focusWindowsPopup();
  }

  function closeWindow(win: DeskWindow) {
    if (win.kind === "pane" && win.paneIndex != null) onClosePane(win.paneIndex);
    if (win.kind !== "popout") return;
    const id = win.id.slice(4);
    const found = registered.find((pop) => pop.id === id);
    if (found) found.close();
    else if (id === "windows") closeWindowsPopup();
    setPopFocus((current) => (current === win.id ? null : current));
    setWins(windowsDeskState());
  }

  function placeWindow(win: DeskWindow, target: "main" | number) {
    if (win.kind === "page") onMove("main", target);
    else if (win.kind === "pane" && win.paneIndex != null) onMove(win.paneIndex, target);
  }

  async function saveFavorites(next: string[]) {
    await saveDesk({ favorites: next });
  }

  async function saveDesk(partial: {
    favorites?: string[];
    workspaces?: DeskWorkspace[];
    active?: string;
    launchers?: DeskLauncher[];
  }) {
    const gen = ++saveGen.current;
    const prev = qc.getQueryData(["desktop-prefs"]);
    qc.setQueryData(["desktop-prefs"], (current: Record<string, unknown> | undefined) =>
      current ? { ...current, ...partial } : current,
    );
    try {
      const saved = await setDesktopPrefs({ data: partial });
      if (saveGen.current !== gen) return;
      qc.setQueryData(["desktop-prefs"], saved);
    } catch {
      if (saveGen.current !== gen) return;
      qc.setQueryData(["desktop-prefs"], prev);
    }
  }

  function currentLayout() {
    const here = layoutRef.current;
    return captureWorkspaceLayout({
      pathname: here.pathname,
      search: here.searchStr,
      hash: here.hash,
      panes: readSplitParams(here.searchStr),
      focus: here.focusedIndex,
      desktop: here.showDesktop,
    });
  }

  function goWorkspace(target: DeskWorkspace) {
    router.history.push(workspaceHref(target));
    onShowDesktop(target.desktop || target.main === "");
    if (target.focus == null) onFocusMain();
    else onFocusPane(target.focus);
  }

  function switchWorkspace(id: string) {
    if (!id || id === layoutRef.current.activeWorkspace) return;
    const here = layoutRef.current;
    const stored = withWorkspaceLayout(here.workspaces, here.activeWorkspace, currentLayout());
    const target = stored.find((workspace) => workspace.id === id);
    if (!target) return;
    snapGen.current += 1;
    void saveDesk({ workspaces: stored, active: id });
    goWorkspace(target);
  }
  switchRef.current = switchWorkspace;

  function rememberActive() {
    const here = layoutRef.current;
    if (!here.activeWorkspace) return;
    const next = withWorkspaceLayout(here.workspaces, here.activeWorkspace, currentLayout());
    if (sameWorkspaceLayouts(next, here.workspaces)) return;
    void saveDesk({ workspaces: next, active: here.activeWorkspace });
  }

  async function useClassic() {
    setMenuOpen(false);
    try {
      const saved = await setDesktopPrefs({ data: { style: "classic" } });
      qc.setQueryData(["desktop-prefs"], saved);
    } catch {
      /* Appearance keeps the same choice and can retry */
    }
  }

  function cycle(direction: 1 | -1) {
    const next = cycleWindowId(
      windowsRef.current.map((win) => win.id),
      focusedRef.current,
      direction,
    );
    const win = windowsRef.current.find((item) => item.id === next);
    if (win) focusWindow(win);
  }

  useEffect(() => {
    const state = { current: CHORD_IDLE };
    function onKey(event: KeyboardEvent) {
      const step = desktopKeyStep(
        state.current,
        {
          key: event.key,
          code: event.code,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          repeat: event.repeat,
          typing: typingTarget(event.target),
        },
        event.type === "keyup" ? "up" : "down",
      );
      state.current = step.state;
      if (!step.action) return;
      event.preventDefault();
      if (step.action === "menu") {
        setMenuOpen((open) => !open);
        setQuery("");
        setCursor(0);
        return;
      }
      if (step.action === "show-desktop") {
        setMenuOpen(false);
        onShowDesktopRef.current(!showDesktopRef.current);
        return;
      }
      if (step.action === "workspace-prev" || step.action === "workspace-next") {
        setMenuOpen(false);
        const here = layoutRef.current;
        const next = stepWorkspaceId(
          here.workspaces.map((workspace) => workspace.id),
          here.activeWorkspace,
          step.action === "workspace-prev" ? -1 : 1,
        );
        if (next) switchRef.current(next);
        return;
      }
      setMenuOpen(false);
      cycle(step.action === "cycle-prev" ? -1 : 1);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  }, [onClosePane, onFocusMain, onFocusPane, onShowDesktop, registered]);

  useEffect(() => {
    const gen = snapGen.current;
    const handle = window.setTimeout(() => {
      if (snapGen.current !== gen) return;
      rememberActive();
    }, 800);
    return () => window.clearTimeout(handle);
  }, [pathname, searchStr, hash, panes, focusedIndex, showDesktop, activeWorkspace]);

  const [desktopHost, setDesktopHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setDesktopHost(document.getElementById("mint-desktop-host"));
  }, [showDesktop]);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointer(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (document.getElementById("mint-menu")?.contains(target)) return;
      if (menuButtonRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[role='menu']")) return;
      setMenuOpen(false);
    }
    window.addEventListener("mousedown", onPointer);
    return () => window.removeEventListener("mousedown", onPointer);
  }, [menuOpen]);

  function openFlyout(moduleId: string, focus: boolean) {
    if (focus) window.dispatchEvent(new Event("mint-flyout-focus-first"));
    setMenuFlyout(moduleId);
  }

  function onMenuKey(event: ReactKeyboardEvent) {
    if (event.key === "Tab") event.preventDefault();
    if (event.key === "Escape" && menuFlyout && !menuInline) {
      event.preventDefault();
      event.stopPropagation();
      setMenuFlyout(null);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      menuButtonRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (menuFlyout && !menuInline) setMenuFlyout(null);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setCursor((current) => {
        const count = menuRows.length;
        if (!count) return 0;
        return (current + delta + count) % count;
      });
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const item = menuRows[menuCursor];
      // Inside the search box, left and right move the text caret.
      const box = event.target;
      if (box instanceof HTMLInputElement && (box.selectionStart !== box.selectionEnd || (event.key === "ArrowLeft" ? box.selectionStart !== 0 : box.selectionStart !== box.value.length))) return;
      if (!item || item.kind !== "module" || !item.pages.length || query.trim()) return;
      event.preventDefault();
      if (!menuInline) {
        if (event.key === "ArrowRight") openFlyout(item.moduleId, true);
        else setMenuFlyout(null);
        return;
      }
      const next = new Set(menuExpanded);
      if (event.key === "ArrowRight") next.add(item.moduleId);
      else next.delete(item.moduleId);
      setMenuExpanded(next);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const item = menuRows[menuCursor];
      if (!menuInline && item && item.kind === "module" && item.pages.length && !query.trim()) {
        openFlyout(item.moduleId, true);
        return;
      }
      if (item && item.path && !(item.mod && (!item.mod.open || item.mod.locked))) launch(item.path, item.page);
    }
  }

  function chooseMenu(win: DeskWindow, entry: WindowMenuEntry) {
    if ((entry.id === "pin" || entry.id === "unpin") && win.moduleId) {
      void saveFavorites(toggleFavorite(favorites, win.moduleId));
      return;
    }
    if (entry.id === "close") closeWindow(win);
    if (entry.moveTo != null) placeWindow(win, entry.moveTo);
  }

  // Taskbar favorites are the pinned sidebar modules, in the sidebar's order.
  const favoriteItems = sidebarRows.filter((row) => row.moduleId !== "me" && favorites.includes(row.moduleId));
  const shownLaunchers = visibleLaunchers(launchers, allowed);
  const menuModule = itemMenu ? inputs.find((item) => item.id === itemMenu.id) ?? null : null;
  const menuWorkspace = workspaces.find((workspace) => workspace.id === workspaceMenu?.id) ?? null;
  function launcherLabel(launcher: DeskLauncher): string {
    if (launcher.name.trim()) return launcher.name.trim();
    const mod = modules.find((item) => item.id === launcher.moduleId);
    return mod ? moduleTitle(mod) : launcher.moduleId;
  }
  const menuWindow = windows.find((win) => win.id === windowMenu?.id) ?? null;
  const person = [fullName.trim() || "Signed in", office.trim()].filter(Boolean).join(" · ");

  const menu = menuOpen ? (
    <div
      id="mint-menu"
      role="dialog"
      aria-label="Menu"
      data-testid="mint-menu"
      data-page-split-chrome=""
      onKeyDown={onMenuKey}
      className="mint-menu fixed left-2 z-[70] flex w-[min(20rem,calc(100vw-1rem))] max-h-[calc(100dvh-var(--mint-panel,2.5rem)-var(--phone-save-bar,0px)-1rem)] flex-col overflow-hidden rounded-sm border border-border-strong bg-surface text-fg shadow-lg"
      style={{ bottom: "calc(var(--mint-panel, 2.5rem) + var(--phone-save-bar, 0px) + 0.5rem)" }}
    >
      <div className="mint-menu-search shrink-0 p-2">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            autoFocus
            data-testid="mint-menu-search"
            aria-label="Search modules"
            value={query}
            placeholder="Search pages"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            className="h-9 w-full rounded-sm border border-border bg-bg/80 pl-8 pr-2 text-sm text-fg placeholder:text-subtle focus:border-border-strong"
          />
        </label>
      </div>
      <MintSidebarMenu
        modules={modules}
        pins={pins}
        activeId={activeId}
        pagesByModule={pagesByModule}
        modulesReady={modulesReady}
        query={query}
        pathname={pathname}
        searchStr={searchStr}
        cursor={cursor}
        onCursor={setCursor}
        expanded={menuExpanded}
        onExpanded={setMenuExpanded}
        flyout={menuFlyout}
        onFlyout={setMenuFlyout}
        inline={menuInline}
        onLaunch={(path, page) => launch(path, page)}
        onItemMenu={(point, moduleId) => setItemMenu({ x: point.clientX, y: point.clientY, id: moduleId })}
      />
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border p-2">
        {favoriteItems.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-label={item.label}
            title={item.label}
            className="grid size-8 place-items-center rounded-sm text-fg hover:bg-raised"
            onClick={() => launch(item.path)}
          >
            <ModuleGlyph id={item.id} className="size-4" />
          </button>
        ))}
        <span className="ml-auto flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="mint-classic"
            className="inline-flex h-8 items-center gap-1 rounded-sm px-2 text-sm hover:bg-raised"
            onClick={() => void useClassic()}
          >
            <Monitor className="size-4" aria-hidden />
            Classic
          </button>
          <button
            type="button"
            data-testid="mint-lock"
            disabled={busy != null}
            className="inline-flex h-8 items-center gap-1 rounded-sm px-2 text-sm hover:bg-raised disabled:opacity-60"
            onClick={() => {
              setBusy("lock");
              void (async () => {
                try {
                  removeStored(sessionStorage, MFA_STORE_KEY);
                  await mfaClear();
                } catch {
                  /* still leave the desk locked */
                }
                window.location.assign(mfaHrefFor(pathname, searchStr));
              })();
            }}
          >
            <Lock className="size-4" aria-hidden />
            Lock
          </button>
          <button
            type="button"
            data-testid="mint-log-out"
            disabled={busy != null}
            className="inline-flex h-8 items-center gap-1 rounded-sm px-2 text-sm hover:bg-raised disabled:opacity-60"
            onClick={() => {
              setBusy("out");
              void (async () => {
                try {
                  removeStored(sessionStorage, MFA_STORE_KEY);
                  await mfaClear();
                } catch {
                  /* still sign out */
                }
                await signOut();
              })().catch(() => setBusy(null));
            }}
          >
            <LogOut className="size-4" aria-hidden />
            {busy === "out" ? "Signing out…" : "Log out"}
          </button>
        </span>
      </div>
    </div>
  ) : null;

  return (
    <>
      <div
        ref={panelRef}
        data-testid="mint-panel"
        data-page-split-chrome=""
        className="mint-panel no-print fixed inset-x-0 z-[35] flex h-10 items-center gap-1 border-t border-border-strong bg-surface px-1 text-fg"
        style={{ bottom: "var(--phone-save-bar, 0px)" }}
      >
        <button
          ref={menuButtonRef}
          type="button"
          data-testid="mint-menu-button"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? "mint-menu" : undefined}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1 rounded-sm border-b-2 px-2 text-sm font-medium",
            menuOpen ? "border-fg bg-raised" : "border-transparent hover:bg-raised",
          )}
          onClick={() => {
            setMenuOpen((open) => !open);
            setQuery("");
            setCursor(0);
          }}
        >
          <Menu className="size-4" aria-hidden />
          Menu
        </button>
        <div data-testid="mint-favorites" className="flex shrink-0 items-center gap-0.5">
          {favoriteItems.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid="mint-favorite"
              aria-label={item.label}
              title={item.label}
              className="grid size-8 place-items-center rounded-sm hover:bg-raised"
              onClick={() => launch(item.path)}
            >
              <ModuleGlyph id={item.id} className="size-4" />
            </button>
          ))}
        </div>
        <div data-testid="mint-window-list" role="toolbar" aria-label="Open windows" className="flex min-w-0 flex-1 items-center gap-1">
          {windows.map((win) => {
            const on = win.id === focusedId && !showDesktop;
            return (
              <button
                key={win.id}
                type="button"
                data-testid="mint-window"
                data-window={win.id}
                aria-current={on ? "true" : undefined}
                title={win.title}
                className={cn(
                  "inline-flex h-8 min-w-0 max-w-[11rem] flex-1 items-center gap-1 rounded-sm border-b-2 px-2 text-left text-sm",
                  on ? "border-fg bg-raised font-medium" : "border-transparent text-muted hover:bg-raised hover:text-fg",
                )}
                {...menuRowHandlers((point) => setWindowMenu({ x: point.clientX, y: point.clientY, id: win.id }))}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
                onAuxClick={(event) => {
                  if (windowPointerAction(win.kind, event.button) !== "close") return;
                  event.preventDefault();
                  closeWindow(win);
                }}
                onClick={() => focusWindow(win)}
              >
                {win.moduleId ? (
                  <ModuleGlyph id={win.moduleId} className="size-3.5 shrink-0" />
                ) : (
                  <Monitor className="size-3.5 shrink-0" aria-hidden />
                )}
                <span className="min-w-0 truncate">{win.title}</span>
              </button>
            );
          })}
        </div>
        <div data-testid="mint-workspaces" role="toolbar" aria-label="Workspaces" className="flex shrink-0 items-center gap-0.5">
          {workspaces.map((workspace, index) => {
            const on = workspace.id === activeWorkspace;
            return (
              <button
                key={workspace.id}
                type="button"
                data-testid="mint-workspace"
                data-workspace={workspace.id}
                aria-pressed={on}
                aria-label={workspace.name === String(index + 1) ? `Workspace ${index + 1}` : `Workspace ${index + 1}, ${workspace.name}`}
                title={workspace.name}
                className={cn(
                  "grid size-6 place-items-center rounded-sm border text-xs",
                  on ? "border-2 border-fg bg-raised font-semibold" : "border-border text-muted hover:bg-raised hover:text-fg",
                )}
                {...menuRowHandlers((point) => setWorkspaceMenu({ x: point.clientX, y: point.clientY, id: workspace.id }))}
                onClick={() => switchWorkspace(workspace.id)}
              >
                {index + 1}
              </button>
            );
          })}
          {workspaces.length < WORKSPACE_MAX ? (
            <button
              type="button"
              data-testid="mint-workspace-add"
              aria-label="Add workspace"
              title="Add workspace"
              className="grid size-6 place-items-center rounded-sm border border-border text-sm text-muted hover:bg-raised hover:text-fg"
              onClick={() => {
                const next = addWorkspace(workspaces);
                if (next.length === workspaces.length) return;
                void saveDesk({ workspaces: next, active: activeWorkspace });
              }}
            >
              +
            </button>
          ) : null}
        </div>
        <MintTray
          now={now}
          zone={zone}
          person={person}
          pendingApprovals={pendingApprovals}
          noticesOpen={noticesOpen}
          onNotices={() => setNoticesOpen((open) => !open)}
          onCloseNotices={() => setNoticesOpen(false)}
          showDesktop={showDesktop}
          onShowDesktop={() => onShowDesktop(!showDesktop)}
        />
      </div>
      {menu && typeof document !== "undefined" ? createPortal(menu, document.body) : null}
      {menuWindow && windowMenu ? (
        <ContextMenu
          x={windowMenu.x}
          y={windowMenu.y}
          testId="mint-window-menu"
          items={windowMenuEntries(menuWindow, panes.length, favorites).map((entry) => ({
            id: entry.id,
            label: entry.label,
            hidden: entry.hidden,
            onSelect: () => chooseMenu(menuWindow, entry),
          }))}
          onClose={() => setWindowMenu(null)}
        />
      ) : null}
      {menuModule && itemMenu && allowed.has(menuModule.id) ? (
        <ContextMenu
          x={itemMenu.x}
          y={itemMenu.y}
          testId="mint-menu-item-menu"
          onClose={() => setItemMenu(null)}
          items={[
            {
              id: "add-desktop",
              label: "Add to desktop",
              hidden: launchers.some((item) => item.moduleId === menuModule.id) || launchers.length >= LAUNCHER_MAX,
              onSelect: () => {
                void saveDesk({ launchers: addLauncher([...launchers], menuModule.id) });
              },
            },
          ]}
        />
      ) : null}
      {menuWorkspace && workspaceMenu ? (
        <ContextMenu
          x={workspaceMenu.x}
          y={workspaceMenu.y}
          testId="mint-workspace-menu"
          onClose={() => setWorkspaceMenu(null)}
          items={[
            {
              id: "rename",
              label: "Rename",
              onSelect: () => setRename({ kind: "workspace", id: menuWorkspace.id, name: menuWorkspace.name }),
            },
            {
              id: "remove",
              label: "Remove",
              hidden: workspaces.length <= 1,
              onSelect: () => {
                const next = removeWorkspace(workspaces, menuWorkspace.id, activeWorkspace);
                snapGen.current += 1;
                void saveDesk({ workspaces: next.workspaces, active: next.active });
                if (next.active !== activeWorkspace) {
                  const target = next.workspaces.find((workspace) => workspace.id === next.active);
                  if (target) goWorkspace(target);
                }
              },
            },
            {
              id: "add",
              label: "Add workspace",
              hidden: workspaces.length >= WORKSPACE_MAX,
              onSelect: () => {
                void saveDesk({ workspaces: addWorkspace(workspaces), active: activeWorkspace });
              },
            },
          ]}
        />
      ) : null}
      {rename ? (
        <Dialog label={rename.kind === "workspace" ? "Rename workspace" : "Rename launcher"} onClose={() => setRename(null)}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (rename.kind === "workspace") {
                void saveDesk({ workspaces: renameWorkspace(workspaces, rename.id, rename.name), active: activeWorkspace });
              } else {
                void saveDesk({ launchers: renameLauncher([...launchers], rename.id, rename.name) });
              }
              setRename(null);
            }}
          >
            <label className="grid w-fit gap-1 text-sm" htmlFor="mint-rename">
              Name
              <Input
                id="mint-rename"
                value={rename.name}
                autoFocus
                className="w-48"
                maxLength={rename.kind === "workspace" ? 24 : 40}
                onChange={(event) => setRename({ ...rename, name: event.target.value })}
              />
            </label>
            <div className="flex gap-2">
              <Button type="submit" size="sm">
                Rename
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={() => setRename(null)}>
                Cancel
              </Button>
            </div>
          </form>
        </Dialog>
      ) : null}
      {showDesktop && desktopHost
        ? createPortal(
            <MintDesktop
              launchers={shownLaunchers}
              labelFor={launcherLabel}
              onOpen={(launcher) => {
                const found = inputs.find((item) => item.id === launcher.moduleId);
                if (found?.path) launch(found.path);
              }}
              onRename={(launcher) => setRename({ kind: "launcher", id: launcher.id, name: launcherLabel(launcher) })}
              onRemove={(launcher) => {
                void saveDesk({ launchers: removeLauncher([...launchers], launcher.id) });
              }}
              onMove={(id, col, row) => {
                void saveDesk({ launchers: moveLauncher([...launchers], id, col, row) });
              }}
            />,
            desktopHost,
          )
        : null}
    </>
  );
}

function MintTray({
  now,
  zone,
  person,
  pendingApprovals,
  noticesOpen,
  onNotices,
  onCloseNotices,
  showDesktop,
  onShowDesktop,
}: {
  now: Date | null;
  zone: string;
  person: string;
  pendingApprovals: number;
  noticesOpen: boolean;
  onNotices: () => void;
  onCloseNotices: () => void;
  showDesktop: boolean;
  onShowDesktop: () => void;
}) {
  const trayRef = useRef<HTMLDivElement>(null);
  const day = now ? localCalendarDay(now) : "";
  const notices = useQuery({
    queryKey: ["shell-notices", day],
    queryFn: () => fetchShellNotices(day),
    enabled: Boolean(day),
    refetchInterval: SHELL_NOTICE_POLL_MS,
    staleTime: 15_000,
  });
  const banners = useQuery({
    queryKey: ["banner-strip"],
    queryFn: () => getBannerStrip(),
    refetchInterval: SHELL_NOTICE_POLL_MS,
  });
  const [hideTimesheet, setHideTimesheet] = useState(false);
  const [noticeAt, setNoticeAt] = useState(0);
  useEffect(() => {
    try {
      setHideTimesheet(sessionStorage.getItem("crok-timesheet-notice-hide") === "1");
    } catch {
      setHideTimesheet(false);
    }
  }, [noticesOpen]);
  const mfgNotices = useMfgNotices();
  const mfgBell = mfgNotices.data && !isModuleNotFound(mfgNotices.data) && "items" in mfgNotices.data ? mfgNotices.data : null;
  const timesheetOn = Boolean(now && inTimesheetHours(now) && notices.data?.timesheetEntered === false && !hideTimesheet);
  const patchOn = notices.data?.patch.on === true;
  const lines = shellNoticeItems({
    timesheetOn,
    patchOn,
    labGpuOn: notices.data?.labGpu === true,
    banners: (banners.data ?? []).map((banner) => ({ id: banner.id, message: banner.message, severity: banner.severity })),
  });
  useEffect(() => {
    if (lines.length < 2) return;
    const timer = window.setInterval(() => setNoticeAt((current) => stepNoticeIndex(current, lines.length, false)), NOTICE_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [lines.length]);
  const currentLine = lines.length ? lines[((noticeAt % lines.length) + lines.length) % lines.length] : null;
  const mfgUnread = mfgBell?.unread ?? 0;
  const bellCount = lines.filter((line) => line.kind !== "patch").length + (pendingApprovals > 0 ? pendingApprovals : 0) + mfgUnread;
  useEffect(() => {
    if (!noticesOpen) return;
    function onPointer(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (trayRef.current?.contains(target)) return;
      onCloseNotices();
    }
    window.addEventListener("mousedown", onPointer);
    return () => window.removeEventListener("mousedown", onPointer);
  }, [noticesOpen, onCloseNotices]);

  let clock: ReactNode = <span className="text-sm text-muted">—</span>;
  if (now) {
    const officeLabel = zone && isTimeZone(zone) ? formatOfficeClock(now, zone) : "";
    const text = officeLabel && officeLabel !== "—" && !/\bUTC\b/.test(officeLabel) ? officeLabel : formatLocalTime(now);
    clock = (
      <time dateTime={now.toISOString()} className="whitespace-nowrap text-sm">
        {text}
      </time>
    );
  }

  return (
    <div ref={trayRef} data-testid="mint-tray" className="relative ml-auto flex min-w-0 items-center gap-0.5">
      <button
        type="button"
        className="grid size-8 shrink-0 place-items-center rounded-sm hover:bg-raised md:hidden"
        aria-label="Search"
        onClick={() => openCommandBar()}
      >
        <Search className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        data-testid="mint-bell"
        aria-expanded={noticesOpen}
        aria-label={bellCount > 0 ? `${bellCount} notifications` : "Notifications"}
        title={currentLine && currentLine.kind !== "patch" ? currentLine.text : "Notifications"}
        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-sm px-1.5 hover:bg-raised"
        onClick={onNotices}
      >
        <Bell className="size-4" aria-hidden />
        {bellCount > 0 ? <span className="text-xs font-medium">{bellCount}</span> : null}
      </button>
      {patchOn ? (
        <button
          type="button"
          data-testid="mint-patch"
          aria-expanded={noticesOpen}
          aria-label="System patch"
          title={currentLine?.text || "System patch"}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-sm border-b-2 border-fg px-1.5 text-sm font-medium hover:bg-raised"
          onClick={onNotices}
        >
          <TriangleAlert className="size-4" aria-hidden />
          Patch
        </button>
      ) : null}
      <div data-testid="mint-clock" className="shrink-0 px-1.5">
        {clock}
      </div>
      <Link
        to="/me"
        data-testid="mint-user"
        title={person}
        aria-label={person}
        className="inline-flex h-8 min-w-0 shrink items-center gap-1 rounded-sm px-1.5 text-sm hover:bg-raised"
      >
        <UserRound className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{person}</span>
      </Link>
      <button
        type="button"
        data-testid="mint-show-desktop"
        aria-pressed={showDesktop}
        aria-label="Show desktop"
        title="Show desktop"
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-sm border-b-2",
          showDesktop ? "border-fg bg-raised" : "border-transparent hover:bg-raised",
        )}
        onClick={onShowDesktop}
      >
        <Monitor className="size-4" aria-hidden />
      </button>
      {noticesOpen ? (
        <div
          data-testid="mint-notices"
          className="absolute bottom-full right-1 z-[70] mb-2 w-[min(24rem,calc(100vw-1rem))] rounded-sm border border-border-strong bg-surface shadow-lg"
        >
          <p className="px-3 pt-2 text-xs font-medium uppercase tracking-wide text-muted">Notices</p>
          <BannerBar />
          {pendingApprovals > 0 ? (
            <Link to="/approvals" className="flex items-center gap-2 px-3 py-2 text-sm">
              <Bell className="size-4" aria-hidden />
              {pendingApprovals} waiting for approval
            </Link>
          ) : null}
          {mfgBell ? (
            <div data-testid="mfg-bell-list" className="border-t border-border">
              <p className="px-3 pt-2 text-xs font-medium">Manufacturing</p>
              <MfgBellItems items={mfgBell.items} />
            </div>
          ) : null}
          {lines.length === 0 && pendingApprovals === 0 && !mfgBell?.items.length ? <p className="px-3 py-2 text-sm text-muted">No notices</p> : null}
        </div>
      ) : null}
    </div>
  );
}
