import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { usePaneFrame, usePaneHost } from "@/components/ui/pane-frame";
import { dialogKeyPlan, focusableElements } from "@/lib/ui/dialog";
import { viewportBox } from "@/lib/ui/pane-frame";
import { placeContextMenu } from "@/lib/ui/context-menu";

const panel =
  "grid w-fit min-w-[min(18rem,calc(100%-2rem),calc(100vw-2rem))] max-h-[min(40rem,calc(100%-2rem),calc(100dvh-2rem))] gap-3 overflow-x-hidden overflow-y-auto rounded-md border border-border-strong bg-surface p-4 text-sm shadow-2xl";

/** Compact edits stop at 24rem. A record focus view may grow to 40rem and still sizes to its fields. */
function panelWidth(wide: boolean): string {
  return wide
    ? "max-w-[min(40rem,calc(100%-2rem),calc(100vw-2rem))]"
    : "max-w-[min(24rem,calc(100%-2rem),calc(100vw-2rem))]";
}

function useDialogKeys(rootRef: RefObject<HTMLElement | null>, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = focusableElements(root);
    (first[0] ?? root).focus();
    const onKey = (event: KeyboardEvent) => {
      const list = rootRef.current ? focusableElements(rootRef.current) : [];
      const current = list.indexOf(document.activeElement as HTMLElement);
      const plan = dialogKeyPlan(event.key, event.shiftKey, list.length, current);
      if (!plan || !rootRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (plan.type === "close") {
        closeRef.current();
        return;
      }
      if (list.length === 0) rootRef.current.focus();
      else list[plan.index]?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus();
    };
  }, [rootRef]);
}

/**
 * A compact modal. It sizes to its content, up to a width and height cap.
 * The page behind it does not scroll. The panel is the only scroller, and only after the cap.
 * Escape closes. Tab stays inside.
 */
export function Dialog({
  label,
  onClose,
  children,
  wide = false,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  /** Record focus. Still sizes to the fields, with a higher cap than a short confirm. */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const host = usePaneHost();
  useDialogKeys(ref, onClose);
  if (!host) return null;
  return createPortal(
    <div className="pointer-events-auto fixed inset-0 z-[70] flex items-center justify-center overflow-hidden bg-black/60 p-4" role="presentation" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={`${panel} ${panelWidth(wide)}`}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    host,
  );
}

/**
 * The same compact panel, anchored near a point, for a small edit that should stay next to its row.
 * Escape closes. Tab stays inside.
 */
export function Popover({
  x,
  y,
  label,
  onClose,
  children,
  wide = false,
}: {
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  children: ReactNode;
  /** Record focus. Still sizes to the fields, with a higher cap than a short edit. */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const pane = usePaneFrame();
  useDialogKeys(ref, onClose);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const place = () => {
      const rect = node.getBoundingClientRect();
      const viewport = viewportBox(window.innerWidth, window.innerHeight);
      const frame = pane?.frame ?? viewport;
      const next = placeContextMenu({
        x,
        y,
        menuWidth: rect.width,
        menuHeight: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        frame,
      });
      node.style.left = `${next.left}px`;
      node.style.top = `${next.top}px`;
      node.style.maxHeight = next.maxHeight == null ? "" : `${next.maxHeight}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [x, y, pane]);
  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || ref.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[role='dialog']")) return;
      closeRef.current();
    };
    window.addEventListener("mousedown", onPointer);
    return () => window.removeEventListener("mousedown", onPointer);
  }, []);
  if (typeof document === "undefined") return null;
  const top = Math.max(8, Math.min(y, window.innerHeight - 16));
  const left = Math.max(8, Math.min(x, window.innerWidth - 16));
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      className={`fixed z-[70] ${panel} ${panelWidth(wide)}`}
      style={{ left, top }}
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}
