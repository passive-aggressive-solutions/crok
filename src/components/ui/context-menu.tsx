import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePaneFrame } from "@/components/ui/pane-frame";
import { eventKeepsBrowserMenu, isContextMenuKey, menuCursor, menuPointFromKey, placeContextMenu, visibleMenuItems, type MenuPlacement } from "@/lib/ui/context-menu";
import { linkCubbyMenuActions, subscribeLinkCubbyMenu } from "@/features/link-cubby/menu-bridge";
import { paneFrameAtPoint } from "@/lib/ui/pane-frame";

export type MenuPoint = { clientX: number; clientY: number };

export type ContextMenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  hidden?: boolean;
  /** Draws a rule before this item. Used for the destructive group. */
  separator?: boolean;
  /** Optional test id on the menu item button. */
  testId?: string;
  onSelect: () => void;
};

/** Right-click, the context-menu key, and Shift+F10 open the menu at this row. */
export function menuRowHandlers(open: (point: MenuPoint) => void): {
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
} {
  return {
    onContextMenu(event) {
      if (eventKeepsBrowserMenu(event)) return;
      event.preventDefault();
      open({ clientX: event.clientX, clientY: event.clientY });
    },
    onKeyDown(event) {
      if (!isContextMenuKey(event)) return;
      event.preventDefault();
      open(menuPointFromKey(event.currentTarget.getBoundingClientRect()));
    },
  };
}

export function menuPointFromButton(event: ReactMouseEvent<HTMLElement>): MenuPoint {
  return menuPointFromKey(event.currentTarget.getBoundingClientRect());
}

/**
 * A menu of data items. Hidden items are left out, including from the arrow keys.
 * Callers pass onSelect and omit, or hide, anything the person cannot use.
 */
export function ContextMenu({
  x,
  y,
  items,
  onClose,
  testId = "context-menu",
}: {
  x: number;
  y: number;
  items: readonly ContextMenuItem[];
  onClose: () => void;
  testId?: string;
}) {
  const extras = useSyncExternalStore(subscribeLinkCubbyMenu, linkCubbyMenuActions, () => []);
  const shown = useMemo(
    () =>
      visibleMenuItems<ContextMenuItem>([
        ...items,
        ...extras.map((action) => ({
          id: action.id,
          label: action.label,
          testId: action.id,
          onSelect: action.onSelect,
        })),
      ]),
    [items, extras],
  );
  const [cursor, setCursor] = useState(0);
  const [place, setPlace] = useState<MenuPlacement | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const pane = usePaneFrame();
  const at = shown.length ? ((cursor % shown.length) + shown.length) % shown.length : 0;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const frame = pane?.frame ?? paneFrameAtPoint(x, y, node);
      const next = placeContextMenu({
        x,
        y,
        menuWidth: node.scrollWidth,
        menuHeight: node.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        frame,
      });
      setPlace((prev) =>
        prev && prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [x, y, shown, pane]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setCursor((n) => menuCursor(shown.length, n, event.key as "ArrowDown" | "ArrowUp"));
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const picked = shown[shown.length ? ((cursor % shown.length) + shown.length) % shown.length : 0];
        if (!picked) return;
        picked.onSelect();
        closeRef.current();
      }
    };
    const onPointer = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [cursor, shown]);
  if (typeof document === "undefined" || shown.length === 0) return null;
  const scrolling = place?.maxHeight != null;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-testid={testId}
      className={`fixed z-[80] grid w-max min-w-max gap-0.5 rounded-sm border border-border bg-surface p-1 shadow-lg ${scrolling ? "overflow-x-hidden overflow-y-auto" : ""}`}
      style={{
        left: place?.left ?? x,
        top: place?.top ?? y,
        maxHeight: place?.maxHeight ?? undefined,
        visibility: place ? "visible" : "hidden",
      }}
    >
      {shown.map((item, index) => (
        <div key={item.id} className="grid">
          {item.separator ? <div role="separator" className="my-1 h-px bg-border" /> : null}
          <button
            type="button"
            role="menuitem"
            data-testid={item.testId}
            className={`h-9 whitespace-nowrap rounded-sm px-3 text-left text-sm ${item.icon ? "flex items-center gap-2" : ""} ${index === at ? "bg-raised" : ""}`}
            onMouseEnter={() => setCursor(index)}
            onClick={() => {
              item.onSelect();
              closeRef.current();
            }}
          >
            {item.icon}
            {item.label}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
