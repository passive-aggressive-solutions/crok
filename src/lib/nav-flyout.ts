/**
 * Hover flyout for a module's sub-pages.
 * The rail no longer expands those pages inline. Timing, the safe triangle,
 * and which Me items an Owner/Admin sees live here so tests can run them
 * without a browser.
 */
import type { NavPage } from "./nav-rail.ts";

/** Wait this long on hover before the panel opens. */
export const FLYOUT_OPEN_MS = 150;

/**
 * After the pointer leaves, stay open this long.
 * A move through the safe triangle holds the panel and restarts this wait
 * once the pointer leaves the triangle without entering the panel.
 */
export const FLYOUT_CLOSE_MS = 300;

export type Point = { x: number; y: number };

export type FlyoutRect = { left: number; top: number; right: number; bottom: number };

/** Inclusive edges, so a point riding the panel's near side still counts. */
export function pointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const cross = (p1: Point, p2: Point, p3: Point) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
  const d1 = cross(p, a, b);
  const d2 = cross(p, b, c);
  const d3 = cross(p, c, a);
  const hasNeg = d1 < -0.01 || d2 < -0.01 || d3 < -0.01;
  const hasPos = d1 > 0.01 || d2 > 0.01 || d3 > 0.01;
  return !(hasNeg && hasPos);
}

/** Triangle from the pointer's exit point to the panel's near (left) edge. */
export function safeTriangle(origin: Point, panel: FlyoutRect): [Point, Point, Point] {
  return [origin, { x: panel.left, y: panel.top }, { x: panel.left, y: panel.bottom }];
}

export function pointerInSafeTriangle(pointer: Point, origin: Point, panel: FlyoutRect): boolean {
  const [a, b, c] = safeTriangle(origin, panel);
  return pointInTriangle(pointer, a, b, c);
}

export type FlyoutPhase = "closed" | "opening" | "open" | "closing";

export type FlyoutState = {
  phase: FlyoutPhase;
  /** When the pending open or close should fire. null means hold. */
  until: number | null;
  origin: Point | null;
};

export function flyoutClosed(): FlyoutState {
  return { phase: "closed", until: null, origin: null };
}

export type FlyoutEvent =
  | { type: "enter"; now: number; coarse: boolean }
  | { type: "leave"; now: number; at: Point; coarse: boolean }
  | { type: "move"; now: number; at: Point; inside: boolean; panel: FlyoutRect | null }
  | { type: "tick"; now: number }
  | { type: "toggle"; now: number }
  | { type: "open"; now: number }
  | { type: "close"; now: number };

export function reduceFlyout(state: FlyoutState, event: FlyoutEvent): FlyoutState {
  switch (event.type) {
    case "close":
      return state.phase === "closed" ? state : flyoutClosed();
    case "toggle":
      return state.phase === "open" || state.phase === "opening" || state.phase === "closing"
        ? flyoutClosed()
        : { phase: "open", until: null, origin: null };
    case "open":
      return state.phase === "open" && state.until == null ? state : { phase: "open", until: null, origin: null };
    case "enter": {
      if (event.coarse) return state;
      if (state.phase === "open" || state.phase === "closing") return { phase: "open", until: null, origin: null };
      if (state.phase === "opening") return state;
      return { phase: "opening", until: event.now + FLYOUT_OPEN_MS, origin: null };
    }
    case "leave": {
      if (event.coarse) return state;
      if (state.phase === "closed") return state;
      if (state.phase === "opening") return flyoutClosed();
      return { phase: "closing", until: event.now + FLYOUT_CLOSE_MS, origin: event.at };
    }
    case "move": {
      if (event.inside) {
        if (state.phase === "open" && state.until == null && state.origin == null) return state;
        if (state.phase === "closed" || state.phase === "opening") return state;
        return { phase: "open", until: null, origin: null };
      }
      if (state.phase !== "closing") return state;
      const inTriangle = Boolean(
        state.origin && event.panel && pointerInSafeTriangle(event.at, state.origin, event.panel),
      );
      if (inTriangle) {
        if (state.until == null) return state;
        return { ...state, until: null };
      }
      if (state.until == null) return { ...state, until: event.now + FLYOUT_CLOSE_MS };
      return state;
    }
    case "tick": {
      if (state.until == null || event.now < state.until) return state;
      if (state.phase === "opening") return { phase: "open", until: null, origin: null };
      if (state.phase === "closing") return flyoutClosed();
      return state;
    }
    default:
      return state;
  }
}

export function flyoutVisible(state: FlyoutState): boolean {
  return state.phase === "open" || state.phase === "closing";
}

export type FlyoutBox = { left: number; top: number; right: number; bottom: number };

const FLYOUT_PANEL_PX = 224;
const FLYOUT_MARGIN_PX = 8;
const FLYOUT_GAP_PX = 4;

/**
 * Place the sub-page panel to the right of the rail. On a narrow drawer the
 * clamped panel would cover the chevron, so it drops below that button
 * (or above it when the row is at the bottom of the screen).
 */
export function flyoutPanelBox(input: {
  anchorRight: number;
  rowTop: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  chevron: FlyoutBox | null;
}): { left: number; top: number; maxHeight: number } {
  const width = FLYOUT_PANEL_PX;
  const margin = FLYOUT_MARGIN_PX;
  const gap = FLYOUT_GAP_PX;
  let left = input.anchorRight + 6;
  if (left + width > input.viewportWidth - margin) {
    left = Math.max(margin, input.viewportWidth - margin - width);
  }
  let maxHeight = Math.max(160, input.viewportHeight - margin * 2);
  let top = input.rowTop;
  const height = input.panelHeight;
  if (height > 0 && top + height > input.viewportHeight - margin) {
    top = Math.max(margin, input.viewportHeight - margin - Math.min(height, maxHeight));
  }
  const chevron = input.chevron;
  if (!chevron) return { left, top, maxHeight };
  const used = height > 0 ? Math.min(height, maxHeight) : maxHeight;
  const overlaps =
    left < chevron.right &&
    left + width > chevron.left &&
    top < chevron.bottom &&
    top + used > chevron.top;
  if (!overlaps) return { left, top, maxHeight };
  const belowTop = chevron.bottom + gap;
  const roomBelow = input.viewportHeight - margin - belowTop;
  if (roomBelow >= 120) {
    return { left, top: belowTop, maxHeight: Math.max(120, Math.min(maxHeight, roomBelow)) };
  }
  const roomAbove = Math.max(0, chevron.top - margin - gap);
  maxHeight = Math.min(maxHeight, roomAbove);
  const aboveUsed = height > 0 ? Math.min(height, maxHeight) : maxHeight;
  top = Math.max(margin, chevron.top - gap - aboveUsed);
  if (top + maxHeight > chevron.top - gap) maxHeight = Math.max(0, chevron.top - gap - top);
  return { left, top, maxHeight };
}

/** Arrow keys inside the menu. "close" returns focus to the chevron. */
export function nextMenuIndex(current: number, count: number, key: string): number | "close" | null {
  if (key === "Escape" || key === "ArrowLeft") return "close";
  if (count <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown") return current < 0 ? 0 : (current + 1) % count;
  if (key === "ArrowUp") return current < 0 ? count - 1 : (current - 1 + count) % count;
  return null;
}

/** Right arrow or Enter on the chevron opens the menu. Space does too, so the button does not scroll the page. */
export function chevronOpens(key: string): boolean {
  return key === "ArrowRight" || key === "Enter" || key === " ";
}

/**
 * Old Me-menu entries. The rail owns Diagnostics now.
 * `/me/diagnostics` and `/me/diagnostics/deploys` redirect to these paths.
 */
export const DIAGNOSTICS_PAGE: NavPage = {
  id: "diagnostics",
  label: "Diagnostics",
  to: "/diagnostics",
  screenNo: 200,
};

export const DEPLOYS_PAGE: NavPage = {
  id: "deploys",
  label: "Deploys",
  to: "/diagnostics/deploys",
  screenNo: 210,
};

/** Me no longer lists Diagnostics. Kept so a caller that still passes the old flags gets the Me pages unchanged. */
export function withMeOps(pages: readonly NavPage[], _opts: { diagnostics: boolean; deploys: boolean }): NavPage[] {
  return pages.filter((page) => page.id !== DIAGNOSTICS_PAGE.id && page.id !== DEPLOYS_PAGE.id);
}

/**
 * Desktop row, divider, and the chrome around them (brand row, padding, Me, sign out).
 * A typical owner menu must fit a 1280×800 laptop. Phone portrait uses the same row.
 */
export const NAV_ROW_PX = 40;
export const NAV_DIVIDER_PX = 9;
export const NAV_CHROME_PX = 160;

export function menuHeightPx(items: number, groups: number): number {
  const dividers = Math.max(0, groups - 1);
  return NAV_CHROME_PX + items * NAV_ROW_PX + dividers * NAV_DIVIDER_PX;
}
