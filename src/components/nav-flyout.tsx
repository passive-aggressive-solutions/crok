import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ModuleGlyph } from "@/components/module-glyph";
import { cn } from "@/lib/cn";
import {

  chevronOpens,
  flyoutClosed,
  flyoutPanelBox,
  flyoutVisible,
  nextMenuIndex,
  reduceFlyout,
  type FlyoutEvent,
  type FlyoutState,
} from "@/lib/nav-flyout";
import { isAppItemId, pageIsCurrent, type NavPage } from "@/lib/nav-rail";

const OPEN_GRID =
  "group-hover/rail:grid group-has-[:focus-visible]/rail:grid group-data-[pinned=true]/rail:grid pointer-coarse:grid hover-none:grid";

/** One history entry for the open flyout, so Back closes it on a touch screen. */
let flyoutHistoryId: string | null = null;
let flyoutHistoryGen = 0;
const flyoutClosers = new Set<() => void>();
let flyoutPopBound = false;

function bindFlyoutPop() {
  if (flyoutPopBound || typeof window === "undefined") return;
  flyoutPopBound = true;
  window.addEventListener("popstate", () => {
    if (!flyoutHistoryId) return;
    flyoutHistoryId = null;
    flyoutHistoryGen += 1;
    for (const close of flyoutClosers) close();
  });
}

function syncFlyoutHistory(id: string, open: boolean, coarse: boolean) {
  if (!coarse || typeof window === "undefined") return;
  bindFlyoutPop();
  if (open) {
    flyoutHistoryGen += 1;
    if (window.history.state?.navFlyout) window.history.replaceState({ navFlyout: id }, "");
    else window.history.pushState({ navFlyout: id }, "");
    flyoutHistoryId = id;
    return;
  }
  if (flyoutHistoryId !== id) return;
  const gen = flyoutHistoryGen;
  queueMicrotask(() => {
    if (flyoutHistoryGen !== gen || flyoutHistoryId !== id) return;
    if (!window.history.state?.navFlyout) {
      flyoutHistoryId = null;
      return;
    }
    flyoutHistoryId = null;
    flyoutHistoryGen += 1;
    window.history.back();
  });
}

type ClaimApi = {
  owner: string | null;
  claim: (id: string) => void;
  release: (id: string) => void;
};

const FlyoutClaimContext = createContext<ClaimApi | null>(null);

/** One open panel per rail or drawer. Hovering the next module closes the last. */
export function FlyoutScope({ children }: { children: ReactNode }) {
  const [owner, setOwner] = useState<string | null>(null);
  const claim = useCallback((id: string) => {
    setOwner((cur) => (cur === id ? cur : id));
  }, []);
  const release = useCallback((id: string) => {
    setOwner((cur) => (cur === id ? null : cur));
  }, []);
  return <FlyoutClaimContext.Provider value={{ owner, claim, release }}>{children}</FlyoutClaimContext.Provider>;
}

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(hover: none), (pointer: coarse)");
    const apply = () => setCoarse(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return coarse;
}

function useNavFlyout(id: string) {
  const claim = useContext(FlyoutClaimContext);
  const claimRef = useRef(claim);
  claimRef.current = claim;
  const [state, setState] = useState<FlyoutState>(flyoutClosed);
  const stateRef = useRef(state);
  stateRef.current = state;

  const dispatch = useCallback((event: FlyoutEvent) => {
    setState((current) => {
      const next = reduceFlyout(current, event);
      stateRef.current = next;
      return next === current ? current : next;
    });
  }, []);

  useEffect(() => {
    const api = claimRef.current;
    if (!api) return;
    if (state.phase === "closed") api.release(id);
    else api.claim(id);
  }, [state.phase, id]);

  useEffect(() => {
    if (claim?.owner && claim.owner !== id && stateRef.current.phase !== "closed") {
      dispatch({ type: "close", now: Date.now() });
    }
  }, [claim?.owner, id, dispatch]);

  useEffect(() => {
    if (state.until == null) return;
    const delay = Math.max(0, state.until - Date.now());
    const timer = window.setTimeout(() => dispatch({ type: "tick", now: Date.now() }), delay);
    return () => window.clearTimeout(timer);
  }, [state.until, state.phase, dispatch]);

  return { state, dispatch, visible: flyoutVisible(state) };
}

function placePanel(anchor: HTMLElement, row: HTMLElement, panel: HTMLElement | null) {
  const host = anchor.getBoundingClientRect();
  const rowBox = row.getBoundingClientRect();
  const chevron = row.querySelector("button[data-testid^='nav-chevron-']");
  const chevronBox = chevron?.getBoundingClientRect();
  return flyoutPanelBox({
    anchorRight: host.right,
    rowTop: rowBox.top,
    panelHeight: panel?.offsetHeight ?? 0,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    chevron: chevronBox
      ? { left: chevronBox.left, top: chevronBox.top, right: chevronBox.right, bottom: chevronBox.bottom }
      : null,
  });
}

/**
 * A module row plus its sub-page panel. The panel is portaled to the rail or
 * drawer root so the scrolling list does not clip it, and so the pointer can
 * cross into it without the rail losing hover.
 */
export function NavModuleFlyout({
  id,
  label,
  pages,
  pathname,
  searchStr,
  labeled = false,
  onNavigate,
  onOpenPage,
  children,
}: {
  id: string;
  label: string;
  pages: readonly NavPage[];
  pathname: string;
  searchStr: string;
  labeled?: boolean;
  onNavigate?: () => void;
  onOpenPage?: (page: NavPage) => void;
  children: ReactNode;
}) {
  const coarse = useCoarsePointer();
  const { state, dispatch, visible } = useNavFlyout(id);
  const stateRef = useRef(state);
  stateRef.current = state;
  const rowRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);
  const appsPinned = useRef(false);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const pendingFocus = useRef<number | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const uid = useId().replace(/:/g, "");
  const menuId = `nav-menu-${id}-${uid}`;
  const titleId = `nav-menu-title-${id}-${uid}`;
  const hasPages = pages.length > 0;

  const pathKey = `${pathname}?${searchStr}`;
  const pathRef = useRef(pathKey);
  useEffect(() => {
    if (pathRef.current === pathKey) return;
    pathRef.current = pathKey;
    dispatch({ type: "close", now: Date.now() });
  }, [pathKey, dispatch]);

  useEffect(() => {
    if (!coarse) return;
    const close = () => {
      if (stateRef.current.phase !== "closed") dispatch({ type: "close", now: Date.now() });
    };
    flyoutClosers.add(close);
    return () => {
      flyoutClosers.delete(close);
    };
  }, [coarse, dispatch]);

  useEffect(() => {
    syncFlyoutHistory(id, visible && coarse, coarse);
  }, [coarse, visible, id]);

  useLayoutEffect(() => {
    const el = rowRef.current?.closest("[data-flyout-root]");
    if (el instanceof HTMLElement) setRoot(el);
  }, [visible]);

  useLayoutEffect(() => {
    if (!visible || !root || !rowRef.current) return;
    const anchor = root.querySelector("[data-flyout-anchor]");
    const host = anchor instanceof HTMLElement ? anchor : root;
    const place = () => {
      if (!rowRef.current) return;
      setPos(placePanel(host, rowRef.current, panelRef.current));
    };
    place();
    const frame = window.requestAnimationFrame(place);
    const later = window.setTimeout(place, 180);
    host.addEventListener("transitionend", place);
    window.addEventListener("resize", place);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(later);
      host.removeEventListener("transitionend", place);
      window.removeEventListener("resize", place);
    };
  }, [visible, root, pages.length]);

  useLayoutEffect(() => {
    if (!visible || !pos || pendingFocus.current == null) return;
    const index = pendingFocus.current;
    pendingFocus.current = null;
    itemRefs.current[index]?.focus();
  }, [visible, pos, pages.length]);

  useEffect(() => {
    if (state.phase !== "closing") return;
    function onMove(event: PointerEvent) {
      const panel = panelRef.current;
      const box = panel?.getBoundingClientRect();
      const target = event.target;
      const inside = Boolean(
        (target instanceof Node && (rowRef.current?.contains(target) || panel?.contains(target))) ||
          (target instanceof Element && target.closest("[data-nav-flyout]")),
      );
      dispatch({
        type: "move",
        now: Date.now(),
        at: { x: event.clientX, y: event.clientY },
        inside,
        panel: box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null,
      });
    }
    document.addEventListener("pointermove", onMove);
    return () => document.removeEventListener("pointermove", onMove);
  }, [state.phase, dispatch]);

  useEffect(() => {
    if (!visible) return;
    function onDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rowRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      dispatch({ type: "close", now: Date.now() });
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [visible, dispatch]);

  useEffect(() => {
    if (!visible) return;
    const scroller = rowRef.current?.closest("nav");
    if (!scroller) return;
    const onScroll = () => dispatch({ type: "close", now: Date.now() });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [visible, dispatch]);

  function leave(event: ReactPointerEvent) {
    const next = event.relatedTarget;
    if (next instanceof Element && (panelRef.current?.contains(next) || next.closest("[data-nav-flyout]"))) return;
    dispatch({
      type: "leave",
      now: Date.now(),
      at: { x: event.clientX, y: event.clientY },
      coarse,
    });
  }

  function focusItem(index: number) {
    const el = itemRefs.current[index];
    if (visible && el) {
      pendingFocus.current = null;
      el.focus();
      return;
    }
    pendingFocus.current = index;
    dispatch({ type: "open", now: Date.now() });
  }

  function onChevronKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (chevronOpens(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      focusItem(0);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      focusItem(event.key === "ArrowUp" ? Math.max(0, pages.length - 1) : 0);
      return;
    }
    if (event.key === "Escape" && visible) {
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "close", now: Date.now() });
      chevronRef.current?.focus();
    }
  }

  function onMenuKey(event: KeyboardEvent) {
    const items = itemRefs.current.filter((item): item is HTMLElement => Boolean(item));
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next = nextMenuIndex(current, items.length, event.key);
    if (next == null) {
      if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLElement) {
        event.preventDefault();
        event.target.click();
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next === "close") {
      dispatch({ type: "close", now: Date.now() });
      chevronRef.current?.focus();
      return;
    }
    items[next]?.focus();
  }

  const panel =
    visible && root && hasPages ? (
      <div
        ref={panelRef}
        data-nav-flyout=""
        data-nav-split=""
        className="fixed z-[60]"
        style={{
          left: pos?.left ?? -9999,
          top: pos?.top ?? 0,
          visibility: pos ? "visible" : "hidden",
        }}
        onPointerEnter={() => dispatch({ type: "enter", now: Date.now(), coarse })}
        onPointerLeave={leave}
        onKeyDown={onMenuKey}
      >
        <span data-testid="nav-flyout-bridge" aria-hidden className="absolute -left-3 top-0 h-full w-3" />
        <div
          id={menuId}
          role="menu"
          aria-labelledby={titleId}
          data-testid={`nav-flyout-${id}`}
          className="max-h-[inherit] w-56 overflow-y-auto rounded-xl border border-white/10 py-1 shadow-[8px_8px_28px_rgba(31,27,22,0.45)]"
          style={{ background: "var(--rail-bg)", color: "var(--rail-ink)", maxHeight: pos?.maxHeight }}
        >
          <div
            id={titleId}
            data-testid="nav-flyout-title"
            className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--rail-muted)]"
          >
            {label}
          </div>
          {pages.map((page, index) => {
            const on = pageIsCurrent(page, pathname, searchStr);
            return (
              <Link
                key={page.id}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                to={page.to}
                search={page.search as never}
                role="menuitem"
                tabIndex={-1}
                data-help={page.id === "new" ? "nav-page-new" : undefined}
                data-testid={`nav-page-${page.id}`}
                aria-current={on ? "page" : undefined}
                onClick={() => {
                  onOpenPage?.(page);
                  onNavigate?.();
                  dispatch({ type: "close", now: Date.now() });
                }}
                className={cn(
                  "flex min-h-10 w-full items-center px-3 text-left text-[13px] leading-tight outline-none",
                  on ? "bg-white/15 font-medium text-[var(--rail-ink)]" : "text-[var(--rail-ink-dim)] hover:bg-white/10 hover:text-[var(--rail-ink)]",
                  "focus-visible:bg-white/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--rail-accent)]",
                )}
              >
                {isAppItemId(page.id) ? <ModuleGlyph id={page.id} className="mr-2 size-4 shrink-0" /> : null}
                {page.label}
              </Link>
            );
          })}
        </div>
      </div>
    ) : null;

  return (
    <div
      ref={rowRef}
      data-testid={`nav-row-${id}`}
      className={cn(
        "relative flex w-full min-w-0 items-center",
        labeled
          ? "px-1"
          : "justify-center group-hover/rail:justify-start group-has-[:focus-visible]/rail:justify-start group-data-[pinned=true]/rail:justify-start pointer-coarse:justify-start hover-none:justify-start group-hover/rail:pl-[6px] group-hover/rail:pr-1 group-has-[:focus-visible]/rail:pl-[6px] group-has-[:focus-visible]/rail:pr-1 group-data-[pinned=true]/rail:px-1 pointer-coarse:pl-[6px] pointer-coarse:pr-1 hover-none:pl-[6px] hover-none:pr-1",
      )}
      onPointerEnter={() => {
        if (!hasPages) return;
        dispatch({ type: "enter", now: Date.now(), coarse });
      }}
      onPointerLeave={leave}
      onClickCapture={(event) => {
        // Applications has no page of its own (/apps redirects to the spreadsheet):
        // a click on the row toggles its flyout, like the chevron, and opens no app.
        if (id !== "apps" || !hasPages) return;
        const target = event.target;
        if (!(target instanceof Element) || !target.closest('[data-testid="nav-mod-apps"]')) return;
        event.preventDefault();
        event.stopPropagation();
        // Hover already opens the flyout under the pointer, so a plain toggle would
        // close it again. A click pins it open; the next click closes it.
        if (appsPinned.current && visible) {
          appsPinned.current = false;
          dispatch({ type: "close", now: Date.now() });
        } else {
          appsPinned.current = true;
          dispatch({ type: "open", now: Date.now() });
        }
      }}
    >
      {children}
      {hasPages ? (
        <button
          ref={chevronRef}
          type="button"
          data-testid={`nav-chevron-${id}`}
          aria-label={`${label} pages`}
          aria-haspopup="menu"
          aria-expanded={visible}
          aria-controls={visible ? menuId : undefined}
          className={cn(
            "shrink-0 place-items-center rounded-lg text-[var(--rail-ink)] outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]",
            labeled ? "grid size-10" : cn("hidden size-8 pointer-coarse:size-10 hover-none:size-10", OPEN_GRID),
          )}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            dispatch({ type: "toggle", now: Date.now() });
          }}
          onKeyDown={onChevronKey}
        >
          <ChevronRight aria-hidden className="size-4" />
        </button>
      ) : null}
      {panel && root ? createPortal(panel, root) : null}
    </div>
  );
}
