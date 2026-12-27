import { useLayoutEffect, useRef, useState } from "react";
import { WindowsView } from "@/components/windows-view";
import { applyFrameBox, bindFrameBox } from "@/lib/split-frame-place";
import { activeWindowsSlot, subscribeWindowsSlots, windowsSlotList } from "@/lib/windows-slot";

/**
 * One Windows desktop for this document. It stays mounted while a pane is showing
 * Windows, including while that pane moves. The route only marks the slot.
 */
export function WindowsKeep() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);

  useLayoutEffect(() => {
    let raf = 0;
    const sync = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        const next = windowsSlotList().length > 0;
        setOn((prev) => (prev === next ? prev : next));
      });
    };
    const stop = subscribeWindowsSlots(sync);
    sync();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      stop();
    };
  }, []);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!on) {
      host.style.visibility = "hidden";
      host.style.pointerEvents = "none";
      host.style.width = "0px";
      host.style.height = "0px";
      return;
    }
    let stopPlace = () => {};
    const follow = () => {
      stopPlace();
      const slot = activeWindowsSlot();
      if (!slot) return;
      const box = slot.getBoundingClientRect();
      applyFrameBox(host, {
        left: Math.round(box.left),
        top: Math.round(box.top),
        width: Math.round(box.width),
        height: Math.round(box.height),
        hidden: box.width < 2 || box.height < 2,
      });
      stopPlace = bindFrameBox(slot, (next) => applyFrameBox(host, next));
    };
    follow();
    const stop = subscribeWindowsSlots(follow);
    return () => {
      stop();
      stopPlace();
    };
  }, [on]);

  return (
    <div ref={hostRef} data-windows-keep="" className="fixed z-[21] overflow-hidden bg-bg">
      {on ? <WindowsView /> : null}
    </div>
  );
}
