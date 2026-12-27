/**
 * Shift+right-click, and a right-click in a text field, keep the browser menu.
 * `contentEditable` is true only when the element itself is editing.
 */
export function shouldKeepBrowserMenu(input: { shiftKey: boolean; tagName: string | null; contentEditable: boolean }): boolean {
  if (input.shiftKey) return true;
  const tag = (input.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  return input.contentEditable;
}

export function eventKeepsBrowserMenu(event: { shiftKey: boolean; target: EventTarget | null }): boolean {
  const node = event.target instanceof Element ? event.target : null;
  const closest = node?.closest("input, textarea, select, [contenteditable]") ?? null;
  const el = closest instanceof HTMLElement ? closest : null;
  return shouldKeepBrowserMenu({
    shiftKey: event.shiftKey,
    tagName: el?.tagName ?? null,
    contentEditable: el?.isContentEditable === true,
  });
}

export function visibleMenuItems<T extends { hidden?: boolean }>(items: readonly T[]): T[] {
  return items.filter((item) => item.hidden !== true);
}

/** Destructive row actions. They stay last, after a separator, when something else is on the menu. */
const DESTRUCTIVE_MENU_IDS = new Set(["delete", "delete-all", "void", "revoke", "clear", "remove", "vendor-return"]);

export function placeDestructiveLast<T extends { id: string }>(items: readonly T[]): (T & { separator?: boolean })[] {
  const keep: T[] = [];
  const end: T[] = [];
  for (const item of items) {
    if (DESTRUCTIVE_MENU_IDS.has(item.id)) end.push(item);
    else keep.push(item);
  }
  const mark = keep.length > 0 && end.length > 0;
  return [
    ...keep.map((item) => ({ ...item })),
    ...end.map((item, index) => ({ ...item, ...(mark && index === 0 ? { separator: true } : {}) })),
  ];
}

/** Right-click is a pointer event. The keyboard opens are the context-menu key and Shift+F10. */
export function isContextMenuKey(event: { key: string; shiftKey?: boolean }): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey === true);
}

export function menuPointFromKey(rect: { left: number; bottom: number }): { clientX: number; clientY: number } {
  return { clientX: rect.left, clientY: rect.bottom };
}

export function menuCursor(length: number, index: number, key: "ArrowDown" | "ArrowUp"): number {
  if (length <= 0) return 0;
  const current = ((index % length) + length) % length;
  if (key === "ArrowDown") return (current + 1) % length;
  return (current - 1 + length) % length;
}

export const MENU_VIEWPORT_MARGIN = 8;

export type MenuPlacement = {
  left: number;
  top: number;
  /** Set only when the menu is taller than the frame. The panel scrolls inside that cap. */
  maxHeight: number | null;
};

export type MenuFrame = { left: number; top: number; width: number; height: number };

/**
 * Open from the anchor toward the bottom-right.
 * Flip left when the menu would pass the right edge, and up when it would pass the bottom.
 * Keep an 8px margin. A menu taller than the frame gets a max height and scrolls inside.
 * With no frame, the frame is the viewport. A pane frame keeps the menu inside that pane.
 */
export function placeContextMenu(input: {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Visible pane, in the same coordinates as x and y. Clamped to the viewport too. */
  frame?: MenuFrame;
  margin?: number;
}): MenuPlacement {
  const margin = input.margin ?? MENU_VIEWPORT_MARGIN;
  const viewportWidth = Math.max(0, input.viewportWidth);
  const viewportHeight = Math.max(0, input.viewportHeight);
  const menuWidth = Math.max(0, input.menuWidth);
  const menuHeight = Math.max(0, input.menuHeight);
  const rawLeft = input.frame ? input.frame.left : 0;
  const rawTop = input.frame ? input.frame.top : 0;
  const rawRight = input.frame ? input.frame.left + input.frame.width : viewportWidth;
  const rawBottom = input.frame ? input.frame.top + input.frame.height : viewportHeight;
  const boxLeft = Math.max(0, rawLeft);
  const boxTop = Math.max(0, rawTop);
  const boxRight = Math.min(viewportWidth, Math.max(boxLeft, rawRight));
  const boxBottom = Math.min(viewportHeight, Math.max(boxTop, rawBottom));
  const innerH = Math.max(0, boxBottom - boxTop - margin * 2);
  const needsScroll = menuHeight > innerH && innerH > 0;
  const height = needsScroll ? innerH : menuHeight;
  const minLeft = boxLeft + margin;
  const minTop = boxTop + margin;
  let left = input.x;
  if (left + menuWidth > boxRight - margin) left = input.x - menuWidth;
  const maxLeft = Math.max(minLeft, boxRight - margin - menuWidth);
  if (left < minLeft) left = minLeft;
  if (left > maxLeft) left = maxLeft;
  let top = input.y;
  if (top + height > boxBottom - margin) top = input.y - height;
  const maxTop = Math.max(minTop, boxBottom - margin - height);
  if (top < minTop) top = minTop;
  if (top > maxTop) top = maxTop;
  return { left, top, maxHeight: needsScroll ? innerH : null };
}
