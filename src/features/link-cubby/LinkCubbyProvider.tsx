import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cleanPagePath, LINK_CUBBY_MAX_ITEMS, LINK_CUBBY_TITLE_MAX } from "@/lib/link-cubby-core";
import { ACCESS_TOAST, isLocked, mergeResolution, redactItem } from "@/lib/link-cubby-targets-core";
import { eventKeepsBrowserMenu } from "@/lib/ui/context-menu";
import { LinkCubbyContext, type LinkCubbyApi } from "./context";
import { setLinkCubbyMenuBridge } from "./menu-bridge";
import { emptyLinkCubby, guessType, MemoryLinkCubbyStore, newId, sanitizeUrl, type LinkCubbyStore } from "./store";
import type { LinkCubbyData, LinkCubbyItem, LinkCubbyTheme, PageRef } from "./types";
import { LinkCubbyOverlay } from "./LinkCubbyOverlay";
import { LinkCubbyMenu } from "./LinkCubbyMenu";
import "./lcubby.css";
import "./saucer.css";
import { Saucer } from "./Saucer";
import { readSaucerPrefs } from "./saucer-prefs";

export interface LinkCubbyProviderProps {
  children: ReactNode;
  /** Server store for the signed-in person. Defaults to memory. */
  store?: LinkCubbyStore;
  /** Persist a finish change. The host writes it on the server. */
  onThemeChange?: (theme: LinkCubbyTheme) => void;
  /** What "Add current page" captures. Default: document.title + location.href. */
  getCurrentPage?: () => PageRef;
  /**
   * Called when the user clicks a link. Default opens in a new tab.
   * CROK: route internal links through the router, and make sure the SERVER
   * re-checks that the user may access the target — Cubby only stores pointers.
   */
  onOpenLink?: (item: LinkCubbyItem) => void;
  /** "global" (default) opens the menu app-wide, "manual" = only via useLinkCubbyContextMenu(), "off". */
  contextMenu?: "global" | "manual" | "off";
  /** Keyboard shortcut, e.g. "Alt+C" (default). Pass null to disable. */
  shortcut?: string | null;
  initialTheme?: LinkCubbyTheme;
  /**
   * Glass level. "full" (default): blurred backdrop + glass panels. "lite": no
   * full-screen blur (cheaper on weak GPUs / software rendering). "off": no
   * backdrop-filter anywhere.
   */
  glass?: "full" | "lite" | "off";
  /** Hard cap on drawers so the cabinet stays on screen. */
  maxDrawers?: number;
}

const MAX_DEFAULT = 12;

function matchShortcut(e: KeyboardEvent, spec: string): boolean {
  const parts = spec.toLowerCase().split("+").map((s) => s.trim());
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  const want = (m: string, on: boolean) => mods.has(m) === on;
  if (!want("alt", e.altKey) || !want("shift", e.shiftKey)) return false;
  if (!want("ctrl", e.ctrlKey) || !want("meta", e.metaKey)) return false;
  return e.key.toLowerCase() === key || e.code.toLowerCase() === `key${key}` || e.code.toLowerCase() === key;
}

export function LinkCubbyProvider({
  children,
  store: storeProp,
  getCurrentPage,
  onOpenLink,
  onThemeChange,
  contextMenu = "global",
  shortcut = "Alt+C",
  initialTheme = "walnut",
  glass = "full",
  maxDrawers = MAX_DEFAULT,
}: LinkCubbyProviderProps) {
  const store = useMemo<LinkCubbyStore>(() => storeProp ?? new MemoryLinkCubbyStore(), [storeProp]);
  const [data, setDataState] = useState<LinkCubbyData>(() => ({ version: 1, drawers: [], updatedAt: 0 }));
  const dataRef = useRef(data);
  const [status, setStatus] = useState<"loading" | "ready">("loading");
  const [mounted, setMounted] = useState(false);
  const [closing, setClosing] = useState(false);
  const [openDrawerId, setOpenDrawer] = useState<string | null>(null);
  const [theme, setTheme] = useState<LinkCubbyTheme>(initialTheme);
  const [menu, setMenu] = useState<{ x: number; y: number; link?: PageRef } | null>(null);
  const [toastMsg, setToastMsg] = useState<{ id: number; text: string } | null>(null);
  const [lastDrawerId, setLastDrawerId] = useState<string | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const returnFocus = useRef<HTMLElement | null>(null);

  // ---- load ------------------------------------------------------------
  useEffect(() => {
    let alive = true;
    (async () => {
      let loaded = await store.load();
      if (!loaded || loaded.drawers.length === 0) loaded = emptyLinkCubby();
      if (!alive) return;
      dataRef.current = loaded;
      setDataState(loaded);
      setStatus("ready");
    })();
    return () => {
      alive = false;
    };
  }, [store]);

  // ---- mutate + debounced save ----------------------------------------
  const update = useCallback(
    (fn: (d: LinkCubbyData) => LinkCubbyData) => {
      const next = { ...fn(dataRef.current), updatedAt: Date.now() };
      dataRef.current = next;
      setDataState(next);
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void store.save(dataRef.current), 250);
    },
    [store],
  );
  useEffect(() => {
    const flush = () => {
      if (saveTimer.current) void store.save(dataRef.current);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [store]);

  const skipThemeWrite = useRef(true);
  useEffect(() => {
    setTheme((current) => (current === initialTheme ? current : initialTheme));
  }, [initialTheme]);
  useEffect(() => {
    if (skipThemeWrite.current) {
      skipThemeWrite.current = false;
      return;
    }
    onThemeChange?.(theme);
  }, [theme, onThemeChange]);

  const toast = useCallback((text: string) => {
    const id = Date.now();
    setToastMsg({ id, text });
    window.setTimeout(() => setToastMsg((t) => (t && t.id === id ? null : t)), 2600);
  }, []);

  // ---- access ----------------------------------------------------------
  // Ask the server again each time the cabinet opens. Edits made since the
  // load stay; only the access fields (and a locked row's words) change.
  const refreshAccess = useCallback(async () => {
    if (!store.refresh) return;
    try {
      const fresh = await store.refresh();
      if (!fresh) return;
      const next = { ...dataRef.current, drawers: mergeResolution(dataRef.current.drawers, fresh.drawers) };
      dataRef.current = next;
      setDataState(next);
    } catch {
      /* keep what is on screen; opening a shortcut checks again */
    }
  }, [store]);

  const markLocked = useCallback((itemId: string, access: "no_access" | "gone") => {
    const next = {
      ...dataRef.current,
      drawers: dataRef.current.drawers.map((d) => ({ ...d, items: d.items.map((i) => (i.id === itemId ? redactItem(i, access) : i)) })),
    };
    dataRef.current = next;
    setDataState(next);
  }, []);

  // ---- actions ---------------------------------------------------------
  const open = useCallback((drawerId?: string) => {
    returnFocus.current = (document.activeElement as HTMLElement) ?? null;
    setMenu(null);
    setClosing(false);
    setMounted(true);
    // Let the entrance play, then slide the requested drawer open.
    setOpenDrawer(null);
    if (drawerId) window.setTimeout(() => setOpenDrawer(drawerId), 650);
    void refreshAccess();
  }, [refreshAccess]);
  const close = useCallback(() => setClosing(true), []);
  const afterClosed = useCallback(() => {
    setMounted(false);
    setClosing(false);
    setOpenDrawer(null);
    returnFocus.current?.focus?.({ preventScroll: true });
  }, []);
  const isOpen = mounted && !closing;
  const toggle = useCallback(() => (isOpen ? close() : open()), [isOpen, open, close]);

  const addLink: LinkCubbyApi["addLink"] = useCallback(
    (drawerId, link) => {
      const url = sanitizeUrl(link.url);
      const title = (link.title.trim() || (url ?? "").replace(/^https?:\/\//, "")).slice(0, LINK_CUBBY_TITLE_MAX);
      if (!url || !title) return null;
      const drawer = dataRef.current.drawers.find((d) => d.id === drawerId);
      if (!drawer) return null;
      if (drawer.items.length >= LINK_CUBBY_MAX_ITEMS) {
        toast(`A drawer holds up to ${LINK_CUBBY_MAX_ITEMS} links`);
        return null;
      }
      const item: LinkCubbyItem = { id: newId(), title, url, type: link.type ?? guessType(url), addedAt: Date.now() };
      if (link.kind) item.kind = link.kind;
      if (link.kind === "screenset" && link.panes?.length) {
        item.panes = [...link.panes];
        item.pins = link.panes.map((_, i) => link.pins?.[i] === true);
      }
      update((d) => ({ ...d, drawers: d.drawers.map((dr) => (dr.id === drawerId ? { ...dr, items: [...dr.items, item] } : dr)) }));
      setLastDrawerId(drawerId);
      return item;
    },
    [update, toast],
  );

  const currentPage = useCallback(
    (): PageRef => {
      if (getCurrentPage) return getCurrentPage();
      const url = cleanPagePath(`${location.pathname}${location.search}${location.hash}`);
      return { title: document.title || url, url };
    },
    [getCurrentPage],
  );

  const addCurrentPage: LinkCubbyApi["addCurrentPage"] = useCallback(
    (drawerId) => {
      const target = drawerId ?? lastDrawerId ?? dataRef.current.drawers[0]?.id;
      if (!target) return null;
      const p = currentPage();
      const item = addLink(target, { title: p.title, url: p.url, type: "page", kind: p.url.startsWith("/") ? "place" : "link" });
      const name = dataRef.current.drawers.find((d) => d.id === target)?.name;
      if (item) toast(`Added to ${name}`);
      return item;
    },
    [addLink, currentPage, lastDrawerId, toast],
  );

  const removeItem = useCallback(
    (drawerId: string, itemId: string) =>
      update((d) => ({ ...d, drawers: d.drawers.map((dr) => (dr.id === drawerId ? { ...dr, items: dr.items.filter((i) => i.id !== itemId) } : dr)) })),
    [update],
  );

  const moveItem = useCallback(
    (itemId: string, toId: string) => {
      const cur = dataRef.current;
      const from = cur.drawers.find((d) => d.items.some((i) => i.id === itemId));
      const item = from?.items.find((i) => i.id === itemId);
      if (!from || !item || from.id === toId) return;
      const dest = cur.drawers.find((d) => d.id === toId);
      if (dest && dest.items.length >= LINK_CUBBY_MAX_ITEMS) {
        toast(`A drawer holds up to ${LINK_CUBBY_MAX_ITEMS} links`);
        return;
      }
      update((d) => ({
        ...d,
        drawers: d.drawers.map((dr) =>
          dr.id === from.id ? { ...dr, items: dr.items.filter((i) => i.id !== itemId) } : dr.id === toId ? { ...dr, items: [...dr.items, item] } : dr,
        ),
      }));
      setLastDrawerId(toId);
      toast(`Moved to ${cur.drawers.find((d) => d.id === toId)?.name}`);
    },
    [update, toast],
  );

  const renameDrawer = useCallback(
    (id: string, name: string) => {
      const n = name.trim().slice(0, 28);
      if (!n) return;
      update((d) => ({ ...d, drawers: d.drawers.map((dr) => (dr.id === id ? { ...dr, name: n } : dr)) }));
    },
    [update],
  );

  const addDrawer = useCallback(
    (name?: string) => {
      if (dataRef.current.drawers.length >= maxDrawers) {
        toast(`Knapsack holds up to ${maxDrawers} drawers`);
        return null;
      }
      const id = newId();
      const hue = Math.floor(Math.random() * 360);
      update((d) => ({ ...d, drawers: [...d.drawers, { id, name: name?.trim() || `Drawer ${d.drawers.length + 1}`, hue, items: [] }] }));
      return id;
    },
    [update, maxDrawers, toast],
  );

  const removeDrawer = useCallback(
    (id: string) => {
      update((d) => ({ ...d, drawers: d.drawers.filter((dr) => dr.id !== id) }));
      setOpenDrawer((o) => (o === id ? null : o));
    },
    [update],
  );

  const openLink = useCallback(
    (item: LinkCubbyItem) => {
      // A shortcut the person lost cannot be opened. It holds no address.
      if (isLocked(item)) {
        toast(ACCESS_TOAST[item.access]);
        return;
      }
      if (!sanitizeUrl(item.url)) return;
      const inApp = item.url.startsWith("/") && !item.url.startsWith("//");
      const go = (url: string) => {
        const target = { ...item, url };
        if (onOpenLink) onOpenLink(target);
        else if (inApp) window.location.assign(url);
        else window.open(url, "_blank", "noopener,noreferrer");
        if (inApp) close();
      };
      // In-app shortcuts are checked by the server again, right now.
      if (inApp && store.check) {
        store
          .check(item)
          .then((r) => {
            if (!r.ok) {
              markLocked(item.id, r.access);
              toast(ACCESS_TOAST[r.access]);
              return;
            }
            go(r.url);
          })
          .catch(() => toast("Could not check access. Try again."));
        return;
      }
      go(item.url);
    },
    [onOpenLink, close, store, toast, markLocked],
  );

  const showContextMenu = useCallback((x: number, y: number, link?: PageRef) => setMenu({ x, y, link }), []);

  // ---- global listeners ------------------------------------------------
  useEffect(() => {
    if (contextMenu !== "global") return;
    const onCtx = (e: MouseEvent) => {
      if (eventKeepsBrowserMenu(e)) return;
      const t = e.target as Element | null;
      if (t?.closest?.("[data-lcubby-root]")) {
        e.preventDefault();
        return;
      }
      if (e.defaultPrevented) return;
      e.preventDefault();
      const a = t?.closest?.("a[href]") as HTMLAnchorElement | null;
      setMenu({ x: e.clientX, y: e.clientY, link: a ? { title: a.textContent?.trim() || a.href, url: a.href } : undefined });
    };
    document.addEventListener("contextmenu", onCtx);
    return () => document.removeEventListener("contextmenu", onCtx);
  }, [contextMenu]);

  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !matchShortcut(e, shortcut) || eventKeepsBrowserMenu(e)) return;
      e.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcut, toggle]);

  useEffect(() => {
    setLinkCubbyMenuBridge({
      menuOn: contextMenu !== "off",
      open: () => open(),
      addPage: () => {
        addCurrentPage();
      },
    });
    return () => setLinkCubbyMenuBridge(null);
  }, [contextMenu, open, addCurrentPage]);

  const api: LinkCubbyApi = {
    isOpen,
    open,
    close,
    toggle,
    status,
    data,
    openDrawerId,
    setOpenDrawer,
    addLink,
    addCurrentPage,
    removeItem,
    moveItem,
    renameDrawer,
    addDrawer,
    removeDrawer,
    openLink,
    theme,
    setTheme,
    showContextMenu,
    lastDrawerId,
    toast,
  };

  return (
    <LinkCubbyContext.Provider value={api}>
      {children}
      {menu && (
        <LinkCubbyMenu
          x={menu.x}
          y={menu.y}
          link={menu.link}
          page={currentPage()}
          shortcutLabel={shortcut}
          onClose={() => setMenu(null)}
        />
      )}
      {mounted &&
        (readSaucerPrefs().ui === "cabinet" ? (
          <LinkCubbyOverlay closing={closing} onClosed={afterClosed} glass={glass} />
        ) : (
          <Saucer closing={closing} onClosed={afterClosed} glass={glass} />
        ))}
      {!mounted && readSaucerPrefs().ui !== "cabinet" && (
        <button type="button" className="ksk-handle" aria-label="Open Knapsack (Alt+C)" title="Knapsack (Alt+C)" data-testid="knapsack-handle" onClick={() => open()} />
      )}
      <div className="lcubby-toast-region" aria-live="polite" data-lcubby-theme={theme}>
        {toastMsg && (
          <div key={toastMsg.id} className="lcubby-toast">
            <span className="lcubby-toast-dot" /> {toastMsg.text}
          </div>
        )}
      </div>
    </LinkCubbyContext.Provider>
  );
}
