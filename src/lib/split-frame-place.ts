/**
 * Where a parked split frame is drawn.
 * The rounded box is the only thing that matters. An unchanged box writes nothing.
 */

export type FrameBox = {
  left: number;
  top: number;
  width: number;
  height: number;
  hidden: boolean;
};

export function frameBox(
  rect: { left: number; top: number; width: number; height: number },
  frameHidden = false,
): FrameBox {
  const left = Math.round(rect.left);
  const top = Math.round(rect.top);
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  return {
    left,
    top,
    width,
    height,
    hidden: frameHidden || !(width >= 2) || !(height >= 2),
  };
}

/** Null when the rounded box matches the last write, so the caller skips style updates. */
export function frameWrite(prev: FrameBox | null, next: FrameBox): FrameBox | null {
  if (
    prev &&
    prev.left === next.left &&
    prev.top === next.top &&
    prev.width === next.width &&
    prev.height === next.height &&
    prev.hidden === next.hidden
  ) {
    return null;
  }
  return next;
}

export function applyFrameBox(node: HTMLElement, box: FrameBox) {
  if (box.hidden) {
    node.style.visibility = "hidden";
    node.style.pointerEvents = "none";
    return;
  }
  node.style.visibility = "visible";
  node.style.pointerEvents = "auto";
  node.style.left = `${box.left}px`;
  node.style.top = `${box.top}px`;
  node.style.width = `${box.width}px`;
  node.style.height = `${box.height}px`;
}

/** The element that actually scrolls this slot. The window capture listener is not used. */
export function scrollParent(node: HTMLElement): HTMLElement | null {
  let el = node.parentElement;
  while (el && el !== document.documentElement) {
    const style = getComputedStyle(el);
    const y = style.overflowY;
    const x = style.overflowX;
    if (y === "auto" || y === "scroll" || x === "auto" || x === "scroll") return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * Follow one slot. The first read is synchronous. Later reads share one frame
 * and skip the write when the rounded box did not change.
 */
export function bindFrameBox(slot: HTMLElement, onBox: (box: FrameBox) => void): () => void {
  let last: FrameBox | null = null;
  let raf = 0;
  let frameHidden = false;
  const flush = () => {
    raf = 0;
    const next = frameBox(slot.getBoundingClientRect(), frameHidden);
    const write = frameWrite(last, next);
    if (!write) return;
    last = write;
    onBox(write);
  };
  const schedule = () => {
    if (raf) return;
    raf = requestAnimationFrame(flush);
  };
  flush();
  const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  ro?.observe(slot);
  let io: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== "undefined") {
    io = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      frameHidden = entry ? !entry.isIntersecting : false;
      schedule();
    });
    io.observe(slot);
  }
  const scroller = scrollParent(slot);
  scroller?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  return () => {
    if (raf) cancelAnimationFrame(raf);
    ro?.disconnect();
    io?.disconnect();
    scroller?.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
  };
}
