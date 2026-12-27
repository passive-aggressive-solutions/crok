/**
 * A popup stays inside the pane that opened it.
 * The frame is that pane's box, cut to the viewport. A single page has no pane,
 * so the frame is the viewport and the old placement stays.
 */

import { placeContextMenu } from "./context-menu.ts";

export type PaneBox = { left: number; top: number; width: number; height: number };

/** Intersection of the pane and the viewport. Null when less than 2px remains. */
export function visiblePaneFrame(pane: PaneBox, viewport: PaneBox): PaneBox | null {
  const left = Math.max(pane.left, viewport.left);
  const top = Math.max(pane.top, viewport.top);
  const right = Math.min(pane.left + pane.width, viewport.left + viewport.width);
  const bottom = Math.min(pane.top + pane.height, viewport.top + viewport.height);
  const width = right - left;
  const height = bottom - top;
  if (!(width >= 2) || !(height >= 2)) return null;
  return { left, top, width, height };
}

export function viewportBox(width: number, height: number): PaneBox {
  return { left: 0, top: 0, width: Math.max(0, width), height: Math.max(0, height) };
}

/**
 * Pane under a viewport point. The ignore node is hidden for the hit test so a
 * menu that is already open does not hide the pane that opened it.
 */
export function paneFrameAtPoint(x: number, y: number, ignore: Element | null): PaneBox {
  const viewport = viewportBox(
    typeof window === "undefined" ? 0 : window.innerWidth,
    typeof window === "undefined" ? 0 : window.innerHeight,
  );
  if (typeof document === "undefined") return viewport;
  let restore: { node: HTMLElement; visibility: string } | null = null;
  if (ignore instanceof HTMLElement) {
    restore = { node: ignore, visibility: ignore.style.visibility };
    ignore.style.visibility = "hidden";
  }
  const hit = document.elementFromPoint(x, y);
  if (restore) restore.node.style.visibility = restore.visibility;
  return paneFrameFromElement(hit, viewport);
}

/** Portal target for a dialog: the open pane layer, or the document when no split is up. */
export function dialogHost(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const layer = document.querySelector("[data-pane-layer]");
  if (layer instanceof HTMLElement) {
    const rect = layer.getBoundingClientRect();
    if (rect.width >= 2 && rect.height >= 2) return layer;
  }
  return document.body;
}

/**
 * The pane that contains this node, or the viewport when the node is not in a split pane.
 * Coordinates are viewport client pixels, the same space as getBoundingClientRect.
 */
export function paneFrameFromElement(node: Element | null, viewport: PaneBox): PaneBox {
  const pane = node?.closest?.("[data-pane-frame]");
  if (!(pane instanceof Element) || typeof pane.getBoundingClientRect !== "function") return viewport;
  const rect = pane.getBoundingClientRect();
  return (
    visiblePaneFrame({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, viewport) ?? viewport
  );
}

/** True when the box sits fully inside the frame, edges included. */
export function boxInsideFrame(
  box: { left: number; top: number; width: number; height: number },
  frame: PaneBox,
  slack = 1,
): boolean {
  return (
    box.left >= frame.left - slack &&
    box.top >= frame.top - slack &&
    box.left + box.width <= frame.left + frame.width + slack &&
    box.top + box.height <= frame.top + frame.height + slack
  );
}

/**
 * Put a small panel next to an anchor and keep it inside the pane (or the window).
 * A panel taller than that frame scrolls inside itself.
 */
export function placeAnchoredPanel(anchor: HTMLElement, pop: HTMLElement, width: number) {
  const rect = anchor.getBoundingClientRect();
  const frame = paneFrameFromElement(anchor, viewportBox(window.innerWidth, window.innerHeight));
  const place = placeContextMenu({
    x: rect.left,
    y: rect.bottom + 4,
    menuWidth: width,
    menuHeight: pop.offsetHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    frame,
  });
  const fit = Math.min(width, Math.max(0, frame.width - 16));
  pop.style.left = `${place.left}px`;
  pop.style.top = `${place.top}px`;
  pop.style.width = `${fit}px`;
  if (place.maxHeight != null) {
    pop.style.maxHeight = `${place.maxHeight}px`;
    pop.style.overflowY = "auto";
  }
}
