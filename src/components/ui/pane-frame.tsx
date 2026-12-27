import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { scrollParent } from "@/lib/split-frame-place";
import { visiblePaneFrame, viewportBox, type PaneBox } from "@/lib/ui/pane-frame";

export type PaneFrameValue = {
  /** Portal target. Null until the layer is measured, or when this frame does not host dialogs. */
  layer: HTMLElement | null;
  /** Visible pane box in viewport pixels. Null until measured. */
  frame: PaneBox | null;
  /** False when the frame is only a stable parent and dialogs stay on the document. */
  portal: boolean;
};

const PaneFrameContext = createContext<PaneFrameValue | null>(null);

function sameBox(left: PaneBox | null, right: PaneBox | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    Math.round(left.left) === Math.round(right.left) &&
    Math.round(left.top) === Math.round(right.top) &&
    Math.round(left.width) === Math.round(right.width) &&
    Math.round(left.height) === Math.round(right.height)
  );
}

/**
 * Marks one split pane and, when `portal` is set, hosts its dialogs.
 * The layer is position:fixed on the pane's visible box with contain:paint,
 * so a fixed dialog inside it fills the pane and cannot paint into the neighbor.
 * An iframe pane leaves `portal` off: its document has its own frame.
 */
export function PaneFrame({
  children,
  className,
  portal = true,
  passthrough = false,
  pane = "pane",
  ...rest
}: HTMLAttributes<HTMLDivElement> & { portal?: boolean; passthrough?: boolean; pane?: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const hosts = portal && !passthrough;
  const [value, setValue] = useState<PaneFrameValue>({ layer: null, frame: null, portal: hosts });

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || passthrough) {
      setValue((prev) => (prev.portal || prev.layer || prev.frame ? { layer: null, frame: null, portal: false } : prev));
      return;
    }
    let raf = 0;
    let lastKey = "";
    const read = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const rect = root.getBoundingClientRect();
        const frame = visiblePaneFrame(
          { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          viewportBox(window.innerWidth, window.innerHeight),
        );
        const layer = hosts ? layerRef.current : null;
        const key = frame
          ? `${Math.round(frame.left)}:${Math.round(frame.top)}:${Math.round(frame.width)}:${Math.round(frame.height)}`
          : "hidden";
        if (layer && frame && key !== lastKey) {
          layer.style.left = `${Math.round(frame.left)}px`;
          layer.style.top = `${Math.round(frame.top)}px`;
          layer.style.width = `${Math.round(frame.width)}px`;
          layer.style.height = `${Math.round(frame.height)}px`;
        }
        lastKey = key;
        setValue((prev) => {
          if (prev.portal === hosts && prev.layer === layer && sameBox(prev.frame, frame)) return prev;
          return { layer, frame, portal: hosts };
        });
      });
    };
    read();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(root);
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(read);
      io.observe(root);
    }
    const scroller = scrollParent(root);
    scroller?.addEventListener("scroll", read);
    window.addEventListener("resize", read);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect();
      io?.disconnect();
      scroller?.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [hosts, passthrough]);

  const api = useMemo(() => value, [value]);

  return (
    <PaneFrameContext.Provider value={api}>
      <div
        ref={rootRef}
        data-pane-frame={passthrough ? undefined : pane}
        className={passthrough ? undefined : cn("relative min-h-0 min-w-0", className)}
        style={passthrough ? { display: "contents" } : undefined}
        {...rest}
      >
        {children}
      </div>
      {hosts && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={layerRef}
              data-pane-layer={pane}
              className="pointer-events-none fixed z-[80] overflow-hidden"
              style={{ contain: "paint", left: 0, top: 0, width: 0, height: 0 }}
            />,
            document.body,
          )
        : null}
    </PaneFrameContext.Provider>
  );
}

/** Null outside a pane. Inside a pane, layer is null until the first measure. */
export function usePaneFrame(): PaneFrameValue | null {
  return useContext(PaneFrameContext);
}

/**
 * Where a full-screen dialog should mount.
 * Outside a pane this is document.body (the window).
 * Inside a pane this is the pane layer, or null while that layer is still measuring.
 */
export function usePaneHost(): HTMLElement | null {
  const pane = usePaneFrame();
  if (typeof document === "undefined") return null;
  if (!pane || !pane.portal) return document.body;
  return pane.layer;
}

/**
 * The same full-screen shell pages already draw.
 * Outside a split it stays in place. Inside a split it mounts in the pane layer,
 * so fixed positioning fills that pane. A tall panel scrolls inside the pane.
 */
export function PaneModal({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const host = usePaneHost();
  if (typeof document === "undefined" || !host) return null;
  const framed = host !== document.body;
  const node = (
    <div {...rest} data-pane-modal="" className={cn("pointer-events-auto", className)}>
      {framed ? (
        <div className="flex max-h-full min-h-0 w-full max-w-full items-center justify-center overflow-y-auto">{children}</div>
      ) : (
        children
      )}
    </div>
  );
  if (!framed) return node;
  return createPortal(node, host);
}
