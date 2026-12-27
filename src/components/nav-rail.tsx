import { Link } from "@tanstack/react-router";
import { LayoutGrid, Lock, Menu, Pin, PinOff, Search, X } from "lucide-react";
import { useEffect, useRef, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { FlyoutScope, NavModuleFlyout } from "@/components/nav-flyout";
import { SaveStatus } from "@/components/save/save-status";
import { ModuleGlyph } from "@/components/module-glyph";
import { ShopSession } from "@/components/shop-session";
import { ShopSwitcher } from "@/components/shop-switcher";
import { cn } from "@/lib/cn";
import { CROKPIT_LOCKED_MESSAGE } from "@/lib/crokpit-core";
import {
  displayModuleName,
  applicationPages,
  sidebarMenuGroups,
  moduleBlurb,
  moduleSelfCurrent,
  pageIsCurrent,
  showsBetaBadge,
  showsStatusDot,
  initialsFromName,
  NAV_RAIL_COLLAPSED_PX,
  NAV_RAIL_EXPANDED_PX,
  tileColor,
  typingTarget,
  type HeaderModule,
  type NavPage,
} from "@/lib/nav-rail";
import type { SavePhase } from "@/lib/save-standard";

const RAIL = "var(--rail-bg)";
const INK = "var(--rail-ink)";

/** Shown while the pointer is over the rail, a keyboard focus is inside it, or it is pinned.
 *  A click does not keep the menu open after the pointer leaves. Full class names so they compile.
 *  The header stays a column until the menu is pinned. Hover and keyboard focus only widen the
 *  overlay, so the module rows stay where the pointer found them. Touch screens widen the same
 *  overlay without a hover. */
const OPEN = {
  inline: "group-hover/rail:inline group-has-[:focus-visible]/rail:inline group-data-[pinned=true]/rail:inline",
  flex: "group-hover/rail:flex group-has-[:focus-visible]/rail:flex group-data-[pinned=true]/rail:flex",
  block: "group-hover/rail:block group-has-[:focus-visible]/rail:block group-data-[pinned=true]/rail:block",
  hidden: "group-hover/rail:hidden group-has-[:focus-visible]/rail:hidden group-data-[pinned=true]/rail:hidden",
  row: "group-data-[pinned=true]/rail:w-auto group-data-[pinned=true]/rail:flex-row",
  wAuto: "group-hover/rail:w-auto group-has-[:focus-visible]/rail:w-auto group-data-[pinned=true]/rail:w-auto",
  flex1: "group-hover/rail:flex-1 group-has-[:focus-visible]/rail:flex-1 group-data-[pinned=true]/rail:flex-1",
  start: "group-hover/rail:justify-start group-has-[:focus-visible]/rail:justify-start group-data-[pinned=true]/rail:justify-start",
  px: "group-hover/rail:px-1 group-has-[:focus-visible]/rail:px-1 group-data-[pinned=true]/rail:px-1",
  px2: "group-hover/rail:px-2 group-has-[:focus-visible]/rail:px-2 group-data-[pinned=true]/rail:px-2",
  wFull: "group-hover/rail:w-full group-has-[:focus-visible]/rail:w-full group-data-[pinned=true]/rail:w-full",
  stretch: "group-hover/rail:items-stretch group-has-[:focus-visible]/rail:items-stretch group-data-[pinned=true]/rail:items-stretch",
  grid: "group-hover/rail:grid group-has-[:focus-visible]/rail:grid group-data-[pinned=true]/rail:grid",
  wide: "group-hover/rail:w-[var(--rail-expanded)] group-has-[:focus-visible]/rail:w-[var(--rail-expanded)] pointer-coarse:w-[var(--rail-expanded)] hover-none:w-[var(--rail-expanded)]",
  shadow:
    "group-hover/rail:shadow-[8px_0_28px_rgba(31,27,22,0.45)] group-has-[:focus-visible]/rail:shadow-[8px_0_28px_rgba(31,27,22,0.45)] pointer-coarse:shadow-[8px_0_28px_rgba(31,27,22,0.45)] hover-none:shadow-[8px_0_28px_rgba(31,27,22,0.45)]",
} as const;

export { ModuleGlyph } from "@/components/module-glyph";

function accessibleName(mod: HeaderModule): string {
  const name = displayModuleName(mod);
  if (mod.locked) return `${name}, locked`;
  if (!mod.open) return `${name}, not launched`;
  if (showsBetaBadge(mod.status)) return `${name}, beta`;
  return name;
}

export function useNavHotkeys(opts: {
  setGrid: Dispatch<SetStateAction<boolean>>;
  setDrawer: Dispatch<SetStateAction<boolean>>;
  /** Right pane keeps its own menu keys off so the two pages do not both open the grid. */
  enabled?: boolean;
}) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (optsRef.current.enabled === false) return;
      if (e.key === "Escape") {
        optsRef.current.setGrid(false);
        optsRef.current.setDrawer(false);
        return;
      }
      if (e.key !== "g" && e.key !== "G") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (typingTarget(e.target)) return;
      e.preventDefault();
      optsRef.current.setDrawer(false);
      optsRef.current.setGrid((open) => !open);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function RailLink({
  mod,
  active,
  current = false,
  labeled,
  temporary,
  rackFault = false,
  rackReason = "",
  onNavigate,
}: {
  mod: HeaderModule;
  active: boolean;
  /** The module's own list, not one of its sub-pages. */
  current?: boolean;
  labeled?: boolean;
  temporary?: boolean;
  rackFault?: boolean;
  rackReason?: string;
  onNavigate?: () => void;
}) {
  const name = displayModuleName(mod);
  const beta = showsBetaBadge(mod.status);
  const dot = showsStatusDot(mod.status);
  const faultTitle = rackFault && rackReason ? rackReason : rackFault ? "Diagnostics needs attention" : "";
  const reveal = labeled ? "" : cn("hidden", OPEN.inline);
  const className = cn(
    "relative flex h-10 min-h-10 min-w-0 items-center gap-2 rounded-xl text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]",
    labeled
      ? "min-w-0 flex-1 px-1.5"
      : cn("w-10 justify-center", OPEN.wAuto, OPEN.flex1, OPEN.start, OPEN.px),
    active ? "bg-[var(--rail-accent)] text-[var(--rail-accent-ink)]" : "text-[var(--rail-ink)] hover:bg-white/10",
    !mod.open && !active && "text-[var(--rail-muted)]",
  );
  const body = (
    <>
      <span className="relative grid size-8 shrink-0 place-items-center">
        {mod.locked ? <Lock aria-hidden className="size-4" /> : <ModuleGlyph id={mod.id} className="size-4" />}
        {rackFault ? (
          <span
            data-testid="diag-link"
            title={faultTitle}
            className={cn(
              "pointer-events-none absolute -right-0.5 -top-0.5 grid size-3.5 place-items-center rounded-full bg-[var(--rail-alert)] text-[9px] font-bold text-[var(--rail-bg)] ring-2",
              active ? "ring-[var(--rail-accent)]" : "ring-[var(--rail-bg)]",
            )}
          >
            !
          </span>
        ) : null}
        {dot ? (
          <span
            data-testid={`nav-dot-${mod.id}`}
            className={cn(
              "pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full ring-2",
              active ? "bg-[var(--rail-bg)] ring-[var(--rail-accent)]" : "bg-[var(--rail-accent)] ring-[var(--rail-bg)]",
            )}
          />
        ) : null}
      </span>
      <span data-nav-label={name} className={cn("min-w-0 flex-1 truncate text-left", reveal)}>{name}</span>
      {beta ? (
        <span
          data-testid={`nav-beta-${mod.id}`}
          className={cn(
            "pointer-events-none absolute right-1 top-0.5 rounded-full bg-black/30 px-1 py-px text-[9px] font-semibold uppercase leading-none tracking-wide",
            reveal,
          )}
        >
          Beta
        </span>
      ) : null}
      {temporary ? <span className={cn("shrink-0 text-[10px] font-medium text-[var(--rail-faint)]", reveal)}>Open</span> : null}
    </>
  );
  const shared = {
    "data-active": active ? "true" : undefined,
    "data-status": mod.status,
    "data-testid": `nav-mod-${mod.id}`,
    className,
    title: mod.locked ? CROKPIT_LOCKED_MESSAGE : !mod.open ? mod.blurb || "Not launched" : name,
    "aria-label": accessibleName(mod),
  };
  if (mod.open && mod.to) {
    return (
      <Link to={mod.to} search={mod.search as never} aria-current={current ? "page" : undefined} onClick={onNavigate} {...shared}>
        {body}
      </Link>
    );
  }
  return (
    <span {...shared} data-nav-closed="true" aria-disabled="true">
      {body}
    </span>
  );
}

function RailGroups({
  modules,
  activeId,
  pins,
  pagesByModule,
  pathname,
  searchStr,
  labeled = false,
  modulesReady = true,
  rackFault = false,
  rackReason = "",
  onNavigate,
  onOpenPage,
}: {
  modules: HeaderModule[];
  activeId: string | null;
  pins: readonly string[];
  pagesByModule: Record<string, NavPage[]>;
  pathname: string;
  searchStr: string;
  labeled?: boolean;
  /** False until myAccess has settled. The default viewer is not the real menu. */
  modulesReady?: boolean;
  rackFault?: boolean;
  rackReason?: string;
  onNavigate?: () => void;
  onOpenPage?: (page: NavPage) => void;
}) {
  if (!modulesReady) return null;
  const { groups, lookup: byId } = sidebarMenuGroups(modules, pins, activeId, pagesByModule.apps ?? []);
  if (!groups.length) {
    return (
      <p className={cn("px-3 text-xs text-[var(--rail-faint)]", !labeled && "sr-only")}>
        Nothing pinned. Open the grid to pin a module.
      </p>
    );
  }
  return (
    <div className={cn("flex flex-col", labeled && "group/nav is-open")}>
      {groups.map((group, index) => (
        <div key={group.id} role="group" aria-label={group.label}>
          {index > 0 ? <div data-testid="nav-divider" aria-hidden className="mx-2 my-1 h-px bg-white/15" /> : null}
          <ul className="flex flex-col">
            {group.items.map((entry) => {
              const mod = byId.get(entry.id);
              if (!mod) return null;
              const pages = entry.id === "apps" ? applicationPages(pagesByModule.apps ?? []) : (pagesByModule[entry.id] ?? []);
              return (
                <li key={entry.id} className="min-w-0">
                  <NavModuleFlyout
                    id={mod.id}
                    label={displayModuleName(mod)}
                    pages={pages}
                    pathname={pathname}
                    searchStr={searchStr}
                    labeled={labeled}
                    onNavigate={onNavigate}
                    onOpenPage={onOpenPage}
                  >
                    <RailLink
                      mod={mod}
                      active={entry.id === activeId}
                      current={mod.page ? pageIsCurrent(mod.page, pathname, searchStr) : moduleSelfCurrent(mod, pathname, searchStr)}
                      labeled={labeled}
                      temporary={entry.temporary}
                      rackFault={mod.id === "diagnostics" && rackFault}
                      rackReason={mod.id === "diagnostics" ? rackReason : ""}
                      onNavigate={
                        mod.page
                          ? () => {
                              // An app row is an Apps page: Windows still opens its popup in the click.
                              if (mod.page) onOpenPage?.(mod.page);
                              onNavigate?.();
                            }
                          : onNavigate
                      }
                    />
                  </NavModuleFlyout>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function MeButton({
  fullName,
  imageUrl,
  active,
  current,
  labeled = false,
  pages,
  pathname,
  searchStr,
  onNavigate,
  onOpenPage,
}: {
  fullName: string;
  imageUrl: string | null;
  active: boolean;
  current: boolean;
  labeled?: boolean;
  pages: NavPage[];
  pathname: string;
  searchStr: string;
  onNavigate?: () => void;
  onOpenPage?: (page: NavPage) => void;
}) {
  const initials = initialsFromName(fullName);
  return (
    <NavModuleFlyout
      id="me"
      label="Me"
      pages={pages}
      pathname={pathname}
      searchStr={searchStr}
      labeled={labeled}
      onNavigate={onNavigate}
      onOpenPage={onOpenPage}
    >
      <Link
        to="/me"
        data-testid="nav-mod-me"
        data-help="shell-welcome"
        data-active={active ? "true" : undefined}
        aria-current={current ? "page" : undefined}
        aria-label={fullName ? `${fullName}, Me` : "Me"}
        title={fullName ? `${fullName} · Me` : "Me"}
        onClick={onNavigate}
        className={cn(
          "flex h-10 min-h-10 min-w-0 items-center gap-2 rounded-xl text-[13px] font-medium text-[var(--rail-ink)] outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]",
          labeled ? "min-w-0 flex-1 px-1.5" : cn("w-10 justify-center", OPEN.wAuto, OPEN.flex1, OPEN.start, OPEN.px),
          active && "bg-[var(--rail-accent)] text-[var(--rail-accent-ink)]",
        )}
      >
        <span className="relative grid size-7 shrink-0 place-items-center">
          {imageUrl ? (
            <img src={imageUrl} alt="" className="size-7 rounded-full object-cover" />
          ) : (
            <span
              aria-hidden
              className={cn(
                "grid size-7 place-items-center rounded-full text-[11px] font-semibold",
                active ? "bg-[var(--rail-bg)] text-[var(--rail-accent)]" : "bg-[var(--rail-accent)] text-[var(--rail-accent-ink)]",
              )}
            >
              {initials || "•"}
            </span>
          )}
        </span>
        <span data-nav-label="Me" className={cn("truncate", labeled ? "" : cn("hidden", OPEN.inline))}>
          Me
        </span>
      </Link>
    </NavModuleFlyout>
  );
}

export function NavRail({
  modules,
  activeId,
  pins,
  pagesByModule,
  pathname,
  searchStr,
  fullName,
  imageUrl,
  onMe,
  gridOpen,
  onGrid,
  rackFault,
  rackReason,
  modulesReady,
  onOpenPage,
  menuPinned,
  menuPinReady,
  onToggleMenuPin,
  menuPinStatus,
  onRetryMenuPin,
}: {
  modules: HeaderModule[];
  activeId: string | null;
  pins: readonly string[];
  pagesByModule: Record<string, NavPage[]>;
  pathname: string;
  searchStr: string;
  fullName: string;
  imageUrl: string | null;
  onMe: boolean;
  gridOpen: boolean;
  onGrid: () => void;
  rackFault: boolean;
  rackReason: string;
  modulesReady: boolean;
  onOpenPage?: (page: NavPage) => void;
  menuPinned: boolean;
  menuPinReady: boolean;
  onToggleMenuPin: () => void;
  menuPinStatus: SavePhase;
  onRetryMenuPin: () => void;
}) {
  const menuPinLabel = menuPinned ? "Unpin menu" : "Pin menu open";
  const pointerUsed = useRef(false);
  const railStyle = {
    background: RAIL,
    "--rail-collapsed": `${NAV_RAIL_COLLAPSED_PX}px`,
    "--rail-expanded": `${NAV_RAIL_EXPANDED_PX}px`,
  } as CSSProperties;
  return (
    <aside
      data-testid="nav-rail"
      data-nav-split=""
      data-pinned={menuPinned ? "true" : "false"}
      data-ready={menuPinReady ? "true" : "false"}
      data-rail-collapsed={NAV_RAIL_COLLAPSED_PX}
      data-rail-expanded={NAV_RAIL_EXPANDED_PX}
      data-flyout-root=""
      data-nav-ready={modulesReady ? "true" : "false"}
      className="group/rail no-print sticky top-0 z-40 hidden h-dvh w-full min-w-0 shrink-0 self-start md:row-start-1 md:block md:[grid-column:1]"
      style={railStyle}
      onPointerDown={() => {
        pointerUsed.current = true;
      }}
      onKeyDown={(event) => {
        if (event.key === "Tab") pointerUsed.current = false;
      }}
      onPointerLeave={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Element && next.closest("[data-nav-flyout]")) return;
        if (menuPinned || !pointerUsed.current) return;
        pointerUsed.current = false;
        const active = document.activeElement;
        if (active instanceof HTMLElement && event.currentTarget.contains(active)) active.blur();
      }}
    >
      <div
        id="nav-rail-panel"
        data-testid="nav-rail-panel"
        data-flyout-anchor=""
        className={cn(
          "absolute inset-y-0 left-0 z-10 flex h-dvh w-full flex-col overflow-hidden border-r border-white/10 transition-[width] duration-150 ease-out",
          OPEN.wide,
          OPEN.shadow,
        )}
        style={{ background: RAIL, color: INK }}
      >
        <div className={cn("flex w-[var(--rail-collapsed)] shrink-0 flex-col items-start gap-1 px-[6px] pt-2", OPEN.row)}>
          <Link
            to="/me"
            aria-label="CROK"
            title="CROK"
            data-testid="shell-brand"
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-display text-sm font-semibold tracking-[0.18em] text-[var(--rail-ink)] hover:bg-white/10",
              OPEN.wAuto,
              OPEN.px2,
            )}
          >
            C<span className={cn("hidden", OPEN.inline)}>ROK</span>
          </Link>
          <button
            type="button"
            data-testid="nav-menu-pin"
            aria-pressed={menuPinned}
            aria-label={menuPinLabel}
            title={menuPinLabel}
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl text-[var(--rail-ink)] hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]",
              menuPinned && "bg-white/10",
            )}
            onClick={onToggleMenuPin}
          >
            {menuPinned ? <PinOff aria-hidden className="size-4" /> : <Pin aria-hidden className="size-4" />}
          </button>
          <button
            type="button"
            data-testid="app-grid-button"
            aria-label="All modules"
            aria-expanded={gridOpen}
            aria-haspopup="dialog"
            aria-controls="app-grid"
            title="All modules (G)"
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl text-[var(--rail-ink)] hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-[var(--rail-accent)]",
              gridOpen && "bg-white/10",
            )}
            onClick={onGrid}
          >
            <LayoutGrid className="size-4" aria-hidden />
          </button>
        </div>
        {menuPinStatus === "idle" ? null : (
          <div className={cn("hidden px-2 pb-1", OPEN.block)}>
            <SaveStatus status={menuPinStatus} onRetry={onRetryMenuPin} className="text-[10px] leading-tight text-[var(--rail-ink-dim)]" />
          </div>
        )}
        <FlyoutScope>
          <nav
            data-testid="module-tabs"
            aria-label="Pinned modules"
            className="mt-1 min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-1 [scrollbar-width:thin]"
          >
            <RailGroups
              modules={modules}
              activeId={activeId}
              pins={pins}
              pagesByModule={pagesByModule}
              pathname={pathname}
              searchStr={searchStr}
              modulesReady={modulesReady}
              rackFault={rackFault}
              rackReason={rackReason}
              onOpenPage={onOpenPage}
            />
          </nav>
          <div className={cn("flex shrink-0 flex-col items-center border-t border-white/10 py-1", OPEN.stretch)}>
            <MeButton
              fullName={fullName}
              imageUrl={imageUrl}
              active={onMe}
              current={pathname === "/me" || pathname === "/me/"}
              pages={pagesByModule.me ?? []}
              pathname={pathname}
              searchStr={searchStr}
              onOpenPage={onOpenPage}
            />
            <ShopSession
              icon
              showLabel="rail"
              className={cn(
                "mt-0.5 h-10 w-10 justify-center rounded-xl px-0 text-[var(--rail-ink)]/80 no-underline hover:bg-white/10 hover:text-[var(--rail-ink)] hover:no-underline",
                OPEN.wFull,
                OPEN.start,
                OPEN.px2,
              )}
            />
          </div>
        </FlyoutScope>
      </div>
    </aside>
  );
}

export function MobileNavBar({
  gridOpen,
  drawerOpen,
  onGrid,
  onDrawer,
  pendingApprovals,
  onSearch,
}: {
  gridOpen: boolean;
  drawerOpen: boolean;
  onGrid: () => void;
  onDrawer: () => void;
  pendingApprovals: number;
  onSearch?: () => void;
}) {
  return (
    <div
      data-testid="mobile-nav"
      className="no-print flex h-14 min-w-0 max-w-full items-center gap-1 overflow-x-hidden border-b border-white/10 px-1.5 md:hidden"
      style={{ background: RAIL, color: INK }}
    >
      <button
        type="button"
        data-testid="app-grid-button-mobile"
        aria-label="All modules"
        aria-expanded={gridOpen}
        aria-haspopup="dialog"
        title="All modules (G)"
        className="grid size-11 shrink-0 place-items-center rounded-xl hover:bg-white/10"
        onClick={onGrid}
      >
        <LayoutGrid className="size-4" aria-hidden />
      </button>
      <Link
        to="/me"
        aria-label="CROK"
        data-testid="mobile-brand"
        className="inline-flex h-11 min-h-11 shrink-0 items-center px-2 font-display text-sm font-semibold tracking-[0.18em]"
      >
        CROK
      </Link>
      {pendingApprovals > 0 ? (
        <Link
          to="/approvals"
          data-testid="approvals-badge"
          aria-label={`${pendingApprovals} waiting for approval`}
          title={`${pendingApprovals} waiting for your approval`}
          className="grid size-11 shrink-0 place-items-center rounded-xl text-sm font-semibold text-[var(--rail-ink)] hover:bg-white/10"
        >
          {pendingApprovals}
        </Link>
      ) : null}
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <ShopSwitcher compact />
        {onSearch ? (
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-xl hover:bg-white/10"
            aria-label="Search"
            onClick={onSearch}
          >
            <Search aria-hidden className="size-5" />
          </button>
        ) : null}
        <button
          type="button"
          className="grid size-11 shrink-0 place-items-center rounded-xl hover:bg-white/10"
          aria-label="Open menu"
          aria-expanded={drawerOpen}
          aria-controls="nav-drawer"
          onClick={onDrawer}
        >
          <Menu aria-hidden className="size-5" />
        </button>
      </div>
    </div>
  );
}

export function NavDrawer({
  open,
  onClose,
  modules,
  activeId,
  pins,
  pagesByModule,
  pathname,
  searchStr,
  fullName,
  imageUrl,
  onMe,
  rackFault,
  rackReason,
  modulesReady,
  onOpenPage,
}: {
  open: boolean;
  onClose: () => void;
  modules: HeaderModule[];
  activeId: string | null;
  pins: readonly string[];
  pagesByModule: Record<string, NavPage[]>;
  pathname: string;
  searchStr: string;
  fullName: string;
  imageUrl: string | null;
  onMe: boolean;
  rackFault: boolean;
  rackReason: string;
  modulesReady: boolean;
  onOpenPage?: (page: NavPage) => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <button type="button" className="absolute inset-0 bg-[var(--rail-bg)]/60" aria-label="Close menu" onClick={onClose} />
      <div
        id="nav-drawer"
        data-nav-split=""
        data-nav-ready={modulesReady ? "true" : "false"}
        data-flyout-root=""
        data-flyout-anchor=""
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        className="absolute inset-y-0 left-0 flex w-[min(100%,18rem)] max-w-full flex-col overflow-x-hidden shadow-2xl"
        style={{ background: RAIL, color: INK }}
      >
        <div className="flex items-center justify-between px-3 py-2">
          <p className="font-display text-sm font-semibold tracking-[0.18em]">CROK</p>
          <button type="button" aria-label="Close menu" className="grid size-11 shrink-0 place-items-center rounded-xl hover:bg-white/10" onClick={onClose}>
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <FlyoutScope>
          <nav aria-label="Pinned modules" className="min-h-0 flex-1 overflow-y-auto pb-1">
            <RailGroups
              modules={modules}
              activeId={activeId}
              pins={pins}
              pagesByModule={pagesByModule}
              pathname={pathname}
              searchStr={searchStr}
              labeled
              modulesReady={modulesReady}
              rackFault={rackFault}
              rackReason={rackReason}
              onNavigate={onClose}
              onOpenPage={onOpenPage}
            />
          </nav>
          <div className="border-t border-white/10 px-2 py-1">
            <MeButton
              fullName={fullName}
              imageUrl={imageUrl}
              active={onMe}
              current={pathname === "/me" || pathname === "/me/"}
              labeled
              pages={pagesByModule.me ?? []}
              pathname={pathname}
              searchStr={searchStr}
              onNavigate={onClose}
              onOpenPage={onOpenPage}
            />
            <ShopSession className="mt-0.5 min-h-11 w-full justify-start rounded-xl px-2 text-[var(--rail-ink)] no-underline hover:bg-white/10 hover:no-underline" />
          </div>
        </FlyoutScope>
      </div>
    </div>
  );
}

function GridTile({
  mod,
  pinned,
  pages,
  pathname,
  searchStr,
  onToggle,
  onOpen,
  onOpenPage,
}: {
  mod: HeaderModule;
  pinned: boolean;
  pages: NavPage[];
  pathname: string;
  searchStr: string;
  onToggle: (id: string) => void;
  onOpen: () => void;
  onOpenPage?: (page: NavPage) => void;
}) {
  const name = displayModuleName(mod);
  const blurb = moduleBlurb(mod);
  const beta = showsBetaBadge(mod.status);
  const pinnable = mod.id !== "me" && mod.rail !== false;
  const inner = (
    <>
      <ModuleGlyph id={mod.id} className="size-4" />
      <span className="mt-1 block break-words pr-6 text-xs font-semibold leading-tight">{name}</span>
      {blurb ? <span className="mt-0.5 line-clamp-1 block break-words text-[10px] leading-snug text-white/80">{blurb}</span> : null}
      {beta ? (
        <span className="pointer-events-none absolute right-7 top-1 rounded-full bg-black/30 px-1 py-px text-[8px] font-semibold uppercase tracking-wide">
          Beta
        </span>
      ) : null}
    </>
  );
  return (
    <div
      className="group relative min-w-0 overflow-hidden rounded-xl text-white"
      style={{ background: tileColor(mod.id) }}
      data-testid={`grid-mod-${mod.id}`}
    >
      {mod.open && mod.to ? (
        <Link
          to={mod.to}
          search={mod.search as never}
          aria-label={accessibleName(mod)}
          onClick={onOpen}
          className="flex min-h-8 flex-col p-2"
        >
          {inner}
        </Link>
      ) : (
        <div data-nav-closed="true" aria-disabled="true" title={mod.blurb || "Not launched"} className="flex min-h-8 flex-col p-2 opacity-70">
          {inner}
        </div>
      )}
      {pages.length ? (
        <ul data-testid="nav-pages" className="flex min-w-0 flex-col gap-0.5 px-1.5 pb-1.5">
          {pages.map((page) => {
            const on = pageIsCurrent(page, pathname, searchStr);
            return (
              <li key={page.id} className="min-w-0">
                <Link
                  to={page.to}
                  search={page.search as never}
                  data-help={page.id === "new" ? "nav-page-new" : undefined}
                  data-testid={page.id === "deploys" ? "deploys-grid-link" : `nav-page-${page.id}`}
                  aria-current={on ? "page" : undefined}
                  onClick={() => {
                    onOpenPage?.(page);
                    onOpen();
                  }}
                  className={cn(
                    "flex min-h-8 min-w-0 items-center break-words rounded-md px-1.5 py-1 text-left text-xs leading-tight",
                    on ? "bg-black/35" : "bg-black/20 hover:bg-black/30",
                  )}
                >
                  {page.label}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {pinnable ? (
        <button
          type="button"
          data-testid={`grid-pin-${mod.id}`}
          aria-pressed={pinned}
          aria-label={pinned ? `Unpin ${name}` : `Pin ${name}`}
          title={pinned ? "Unpin" : "Pin"}
          className="absolute right-0.5 top-0.5 grid size-7 place-items-center rounded-full bg-black/30 text-white hover:bg-black/45 focus-visible:ring-2 focus-visible:ring-white"
          onClick={() => onToggle(mod.id)}
        >
          {pinned ? <X aria-hidden className="size-3.5" /> : <Pin aria-hidden className="size-3.5" />}
        </button>
      ) : null}
    </div>
  );
}

export function AppGrid({
  open,
  onClose,
  modules,
  pins,
  onTogglePin,
  pagesByModule,
  pathname,
  searchStr,
  pinStatus,
  onRetryPin,
  onOpenPage,
}: {
  open: boolean;
  onClose: () => void;
  modules: HeaderModule[];
  pins: readonly string[];
  onTogglePin: (id: string) => void;
  pagesByModule: Record<string, NavPage[]>;
  pathname: string;
  searchStr: string;
  pinStatus: SavePhase;
  onRetryPin: () => void;
  onOpenPage?: (page: NavPage) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-2 sm:p-4">
      <button type="button" className="absolute inset-0 bg-[var(--rail-bg)]/55" aria-label="Close modules" onClick={onClose} />
      <div
        ref={ref}
        id="app-grid"
        data-nav-split=""
        role="dialog"
        aria-modal="true"
        aria-label="All modules"
        tabIndex={-1}
        data-testid="app-grid"
        className="relative z-10 max-h-[calc(100dvh-1rem)] w-full min-w-0 max-w-3xl overflow-x-hidden overflow-y-auto rounded-xl border border-[var(--rail-panel-line)] bg-[var(--rail-panel)] p-2 shadow-2xl outline-none sm:max-h-[calc(100dvh-2rem)]"
      >
        <div className="mb-2 flex items-center gap-2 px-1">
          <h2 className="font-display text-base font-semibold tracking-tight text-[var(--rail-panel-ink)]">Modules</h2>
          <SaveStatus status={pinStatus} onRetry={onRetryPin} />
          <button
            type="button"
            aria-label="Close"
            className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-full px-2 text-xs font-medium text-[var(--rail-panel-muted)] hover:bg-black/5"
            onClick={onClose}
          >
            Esc
          </button>
        </div>
        <div className="min-w-0 columns-3 gap-x-1 sm:columns-4 lg:columns-5">
          {modules.map((mod) => (
            <div key={mod.id} className="mb-1 block w-full break-inside-avoid">
              <GridTile
                mod={mod}
                pinned={mod.id === "me" || pins.includes(mod.id)}
                pages={pagesByModule[mod.id] ?? []}
                pathname={pathname}
                searchStr={searchStr}
                onToggle={onTogglePin}
                onOpen={onClose}
                onOpenPage={onOpenPage}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function navShellClass(fill?: boolean): string {
  return cn("grid bg-bg", fill ? "h-dvh grid-rows-1 overflow-hidden" : "min-h-dvh");
}

