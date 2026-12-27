/**
 * The Mint start menu's module list. It is the Classic sidebar's list:
 * same modules, same order, same dividers between groups, same sub-pages,
 * and Me under the list. Both read `sidebarMenuGroups` and the same
 * `pagesByModule`, so they cannot drift apart.
 */
import { ChevronRight, Lock } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ModuleGlyph } from "@/components/module-glyph";
import { menuRowHandlers } from "@/components/ui/context-menu";
import { cn } from "@/lib/cn";
import {
  MINT_FLYOUT_DELAY_MS,
  MINT_FLYOUT_MIN_WIDTH,
  MINT_FLYOUT_WIDTH,
  mintFlyoutBox,
  mintSidebarRows,
  mintSidebarVisibleRows,
} from "@/lib/mint-sidebar-menu";
import {
  isAppItemId,
  navPageHref,
  pageIsCurrent,
  showsBetaBadge,
  showsStatusDot,
  type HeaderModule,
  type NavPage,
} from "@/lib/nav-rail";

const EMPTY_SET: ReadonlySet<string> = new Set();

/** Phone widths keep the inline expansion. */
export function useMintInlineMenu(): boolean {
  const query = `(max-width: ${MINT_FLYOUT_MIN_WIDTH - 1}px)`;
  const [inline, setInline] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const apply = () => setInline(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [query]);
  return inline;
}

export function MintSidebarMenu({
  modules,
  pins,
  activeId,
  pagesByModule,
  modulesReady,
  query,
  pathname,
  searchStr,
  cursor,
  onCursor,
  expanded,
  onExpanded,
  flyout,
  onFlyout,
  inline,
  onLaunch,
  onItemMenu,
}: {
  modules: readonly HeaderModule[];
  pins: readonly string[];
  activeId: string | null;
  pagesByModule: Record<string, NavPage[]>;
  modulesReady: boolean;
  query: string;
  pathname: string;
  searchStr: string;
  cursor: number;
  onCursor: (index: number) => void;
  expanded: ReadonlySet<string>;
  onExpanded: (next: ReadonlySet<string>) => void;
  /** Desktop pop-out (cascade) for one parent; null when closed. */
  flyout: string | null;
  onFlyout: (moduleId: string | null) => void;
  /** True on phone widths: children expand inline instead of in a pop-out. */
  inline: boolean;
  onLaunch: (path: string, page?: NavPage) => void;
  onItemMenu?: (point: { clientX: number; clientY: number }, moduleId: string) => void;
}) {
  const base = useMemo(
    () => mintSidebarRows({ modules, pins, activeId, pagesByModule }),
    [modules, pins, activeId, pagesByModule],
  );
  const searching = query.trim().length > 0;
  // Desktop: children live in the pop-out, never inline. Search stays flat.
  const inlineExpanded = inline ? expanded : EMPTY_SET;
  const rows = useMemo(() => mintSidebarVisibleRows(base, query, inlineExpanded), [base, query, inlineExpanded]);
  const itemAt = rows.length ? ((cursor % rows.length) + rows.length) % rows.length : 0;

  const timer = useRef<number | null>(null);
  const flyoutRef = useRef(flyout);
  flyoutRef.current = flyout;
  function cancelFlyoutTimer() {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  }
  /** Open (or close, with null) after the hover delay. `keep` re-arms a pending close only if still open. */
  function scheduleFlyout(moduleId: string | null, keep = false) {
    cancelFlyoutTimer();
    if (keep && !flyoutRef.current) return;
    const target = keep ? null : moduleId;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      onFlyout(target);
    }, MINT_FLYOUT_DELAY_MS);
  }
  useEffect(() => cancelFlyoutTimer, []);
  useEffect(() => {
    if (searching || inline) onFlyout(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, inline]);

  const flyoutParent = !inline && !searching && flyout ? base.find((row) => row.moduleId === flyout && row.pages.length) : undefined;
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelPos, setPanelPos] = useState<{ left: number; top: number; maxHeight: number; side: "right" | "left" } | null>(null);
  const focusFirst = useRef(false);
  useLayoutEffect(() => {
    if (!flyoutParent) {
      setPanelPos(null);
      return;
    }
    const place = () => {
      const menu = document.getElementById("mint-menu");
      const rowEl = document.querySelector(`[data-mint-row="${CSS.escape(flyoutParent.moduleId)}"]`);
      if (!menu || !(rowEl instanceof HTMLElement)) return;
      const menuBox = menu.getBoundingClientRect();
      const rowBox = rowEl.getBoundingClientRect();
      const panel = document.querySelector('[data-testid="mint-panel"]');
      const taskbar = panel instanceof HTMLElement ? panel.getBoundingClientRect().height : 0;
      setPanelPos(
        mintFlyoutBox({
          menuLeft: menuBox.left,
          menuRight: menuBox.right,
          rowTop: rowBox.top,
          panelWidth: MINT_FLYOUT_WIDTH,
          panelHeight: panelRef.current?.offsetHeight ?? 0,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          bottomInset: taskbar,
        }),
      );
    };
    place();
    const frame = window.requestAnimationFrame(place);
    window.addEventListener("resize", place);
    const list = document.querySelector('[data-testid="mint-menu-list"]');
    list?.addEventListener("scroll", place, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      list?.removeEventListener("scroll", place);
    };
  }, [flyoutParent]);
  useEffect(() => {
    if (!flyoutParent || !panelPos || !focusFirst.current) return;
    focusFirst.current = false;
    panelRef.current?.querySelector<HTMLElement>("[data-mint-flyout-item]")?.focus();
  }, [flyoutParent, panelPos]);
  useEffect(() => {
    const onFocus = () => {
      focusFirst.current = true;
    };
    window.addEventListener("mint-flyout-focus-first", onFocus);
    return () => window.removeEventListener("mint-flyout-focus-first", onFocus);
  }, []);
  useEffect(() => {
    if (!flyoutParent) return;
    function onDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(`[data-mint-row="${CSS.escape(flyoutParent!.moduleId)}"]`)) return;
      onFlyout(null);
    }
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyoutParent]);

  function onPanelKey(event: ReactKeyboardEvent) {
    const items = [...(panelRef.current?.querySelectorAll<HTMLElement>("[data-mint-flyout-item]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      if (items.length) items[(at + delta + items.length) % items.length]?.focus();
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      const parentId = flyoutParent?.moduleId;
      onFlyout(null);
      if (parentId) {
        const index = rows.findIndex((row) => row.kind === "module" && row.moduleId === parentId);
        if (index >= 0) onCursor(index);
        document.querySelector<HTMLElement>(`[data-mint-row="${CSS.escape(parentId)}"] button`)?.focus();
      }
    }
  }

  if (!modulesReady) return <ul className="min-h-0 flex-1 overflow-y-auto p-1" aria-label="Pages" />;

  return (
    <>
    <ul className="min-h-0 flex-1 overflow-y-auto p-1" aria-label="Pages" data-testid="mint-menu-list">
      {rows.length === 0 ? <li className="px-3 py-2 text-sm text-muted">No matching page</li> : null}
      {rows.map((row, index) => {
        const on = index === itemAt;
        const isModule = row.kind === "module";
        const hasPages = isModule && row.pages.length > 0 && !searching;
        const open = expanded.has(row.moduleId);
        const status = row.mod?.status ?? "live";
        const beta = isModule && showsBetaBadge(status);
        const dot = isModule && showsStatusDot(status);
        const locked = Boolean(row.mod?.locked);
        const closed = isModule && row.mod ? !row.mod.open : false;
        const current = row.page ? pageIsCurrent(row.page, pathname, searchStr) : isModule && row.moduleId === activeId;
        const label = searching ? row.searchLabel : row.label;
        return (
          <li key={row.key}>
            {row.dividerBefore ? <div data-testid="mint-menu-divider" aria-hidden className="mx-2 my-1 h-px bg-border-strong" /> : null}
            <div
              data-mint-row={row.moduleId}
              className={cn(
                "flex w-full items-center rounded-sm border-l-2",
                on || (!inline && flyout === row.moduleId && isModule)
                  ? "border-[var(--rail-accent)] bg-raised font-medium text-fg"
                  : "border-transparent",
              )}
              onPointerEnter={(event) => {
                if (inline || event.pointerType === "touch" || searching) return;
                if (isModule && row.pages.length) scheduleFlyout(row.moduleId);
                else scheduleFlyout(null);
              }}
              onPointerLeave={(event) => {
                if (inline || event.pointerType === "touch") return;
                scheduleFlyout(flyout, true);
              }}
            >
              <button
                type="button"
                data-testid={isModule ? "mint-menu-item" : "mint-menu-page"}
                data-module={row.moduleId}
                data-item={row.id}
                aria-current={current ? "page" : undefined}
                aria-disabled={closed || locked ? true : undefined}
                className={cn(
                  "mint-menu-item relative flex h-9 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]",
                  row.kind === "page" && "pl-10",
                  (closed || locked) && "text-muted",
                )}
                onMouseEnter={() => onCursor(index)}
                {...(isModule && onItemMenu ? menuRowHandlers((point) => onItemMenu(point, row.moduleId)) : {})}
                onClick={() => {
                  if (closed || locked || !row.path) return;
                  onLaunch(row.path, row.page);
                }}
              >
                {row.kind === "page" ? null : (
                  <span className="relative grid size-6 shrink-0 place-items-center">
                    {locked ? <Lock aria-hidden className="size-4" /> : <ModuleGlyph id={row.moduleId} className="size-4 shrink-0" />}
                    {dot ? <span data-testid={`mint-dot-${row.id}`} className="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-fg" /> : null}
                  </span>
                )}
                <span className="min-w-0 flex-1 break-words">{label}</span>
                {beta ? <span data-testid={`mint-beta-${row.id}`} className="shrink-0 rounded-full bg-fg/15 px-1 py-px text-[9px] font-semibold uppercase tracking-wide">Beta</span> : null}
              </button>
              {hasPages ? (
                <button
                  type="button"
                  data-testid={`mint-menu-expand-${row.moduleId}`}
                  aria-label={`${row.label} pages`}
                  aria-expanded={inline ? open : flyout === row.moduleId}
                  aria-haspopup={inline ? undefined : "menu"}
                  className="grid size-9 shrink-0 place-items-center rounded-sm text-muted outline-none hover:bg-raised hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]"
                  onClick={() => {
                    if (!inline) {
                      cancelFlyoutTimer();
                      onFlyout(flyout === row.moduleId ? null : row.moduleId);
                      return;
                    }
                    const next = new Set(expanded);
                    if (next.has(row.moduleId)) next.delete(row.moduleId);
                    else next.add(row.moduleId);
                    onExpanded(next);
                  }}
                >
                  <ChevronRight aria-hidden className={cn("size-4 transition-transform", inline && open && "rotate-90")} />
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
    {flyoutParent && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={panelRef}
            role="menu"
            aria-label={`${flyoutParent.label} pages`}
            data-testid={`mint-flyout-${flyoutParent.moduleId}`}
            data-side={panelPos?.side}
            className="mint-menu fixed z-[80] overflow-y-auto rounded-sm border border-border-strong bg-surface py-1 text-fg shadow-lg"
            style={{
              left: panelPos?.left ?? -9999,
              top: panelPos?.top ?? 0,
              width: MINT_FLYOUT_WIDTH,
              maxHeight: panelPos?.maxHeight,
              visibility: panelPos ? "visible" : "hidden",
            }}
            onPointerEnter={() => cancelFlyoutTimer()}
            onPointerLeave={(event) => {
              if (event.pointerType === "touch") return;
              scheduleFlyout(null);
            }}
            onKeyDown={onPanelKey}
          >
            {flyoutParent.pages.map((page) => {
              const on = pageIsCurrent(page, pathname, searchStr);
              return (
                <button
                  key={page.id}
                  type="button"
                  role="menuitem"
                  data-mint-flyout-item=""
                  data-testid={`mint-flyout-page-${page.id}`}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "mint-menu-item flex min-h-9 w-full items-center px-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--rail-accent)]",
                    on ? "bg-raised font-medium text-fg" : "text-fg hover:bg-raised",
                  )}
                  onClick={() => {
                    onFlyout(null);
                    onLaunch(navPageHref(page), page);
                  }}
                >
                  {isAppItemId(page.id) ? <ModuleGlyph id={page.id} className="mr-2 size-4 shrink-0" /> : null}
                  {page.label}
                </button>
              );
            })}
          </div>,
          document.body,
        )
      : null}
    </>
  );
}
