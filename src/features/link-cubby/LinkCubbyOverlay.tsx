import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Cabinet } from "./Cabinet";
import { useLinkCubby } from "./context";
import { Icon } from "./icons";
import { Inspector } from "./Inspector";
import { easeInCubic, easeOutCubic, tweenVar, usePrefersReducedMotion } from "./springs";

/** Full-screen overlay: blurred backdrop, 3D cabinet, drawer inspector. */
export function LinkCubbyOverlay({ closing, onClosed, glass }: { closing: boolean; onClosed(): void; glass: "full" | "lite" | "off" }) {
  const cubby = useLinkCubby();
  const reduced = usePrefersReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const dims = useRef({ w: 780, h: 480 });
  const [scale, setScale] = useState(1);
  const enterCancel = useRef<() => void>(() => {});

  const fit = useCallback(() => {
    const a = areaRef.current;
    if (!a) return;
    const { w, h } = dims.current;
    const s = Math.min((a.clientWidth - 24) / (w + 40), (a.clientHeight - 24) / (h + 70), 1.25);
    setScale(Math.max(0.42, +s.toFixed(3)));
  }, []);
  const onFit = useCallback(
    (w: number, h: number) => {
      dims.current = { w, h };
      fit();
    },
    [fit],
  );
  useLayoutEffect(() => {
    fit();
    const ro = new ResizeObserver(fit);
    if (areaRef.current) ro.observe(areaRef.current);
    return () => ro.disconnect();
  }, [fit]);

  // entrance
  useLayoutEffect(() => {
    const el = rootRef.current!;
    if (reduced) el.style.setProperty("--e", "1");
    else enterCancel.current = tweenVar(el, "--e", 0, 1, 1150, easeOutCubic);
    return () => enterCancel.current();
  }, [reduced]);

  // exit
  useEffect(() => {
    if (!closing) return;
    const el = rootRef.current!;
    enterCancel.current();
    if (reduced) {
      const t = window.setTimeout(onClosed, 120);
      return () => window.clearTimeout(t);
    }
    const cur = parseFloat(el.style.getPropertyValue("--e") || "1");
    return tweenVar(el, "--e", Math.min(1, cur), 0, 260, easeInCubic, onClosed);
  }, [closing, reduced, onClosed]);

  // keyboard: Esc closes, Tab is trapped inside the dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const t = e.target as HTMLElement;
        if (t.matches("input, textarea, select")) return; // fields handle their own Esc
        e.preventDefault();
        cubby.close();
      } else if (e.key === "Tab") {
        const root = rootRef.current;
        if (!root) return;
        const f = Array.from(root.querySelectorAll<HTMLElement>('button, input, select, a[href], [tabindex="0"]')).filter(
          (n) => !n.hasAttribute("disabled") && n.tabIndex >= 0 && n.offsetParent !== null,
        );
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [cubby]);

  useEffect(() => {
    const t = window.setTimeout(() => rootRef.current?.querySelector<HTMLElement>(".lcubby-front")?.focus({ preventScroll: true }), 80);
    return () => window.clearTimeout(t);
  }, []);

  const open = cubby.data.drawers.find((d) => d.id === cubby.openDrawerId) ?? null;
  const total = cubby.data.drawers.reduce((n, d) => n + d.items.length, 0);

  return createPortal(
    <div
      ref={rootRef}
      className="lcubby-overlay"
      data-lcubby-theme={cubby.theme}
      data-lcubby-root
      data-reduced={reduced}
      data-glass={glass}
      role="dialog"
      aria-modal="true"
      aria-label="Knapsack"
      data-testid="link-cubby"
    >
      <div className="lcubby-backdrop" onPointerDown={() => cubby.close()} />
      <div className="lcubby-spot" />

      <header className="lcubby-header">
        <div className="lcubby-brand">
          <span className="lcubby-brand-mark">{Icon.cabinet}</span>
          <div>
            <h2>Knapsack</h2>
            <p>
              {cubby.data.drawers.length} drawers · {total} links
            </p>
          </div>
        </div>
        <div className="lcubby-header-actions">
          <button
            className="lcubby-btn"
            onClick={() => cubby.setTheme(cubby.theme === "walnut" ? "carbon" : "walnut")}
            aria-label={`Switch finish, now ${cubby.theme}`}
            data-testid="link-cubby-finish"
            title="Switch finish"
          >
            {Icon.swatch}
            <span className="max-sm:hidden">{cubby.theme === "walnut" ? "Walnut" : "Carbon"}</span>
          </button>
          <button className="lcubby-btn" onClick={() => { const id = cubby.addDrawer(); if (id) window.setTimeout(() => cubby.setOpenDrawer(id), 150); }}>
            {Icon.plus}
            <span className="max-sm:hidden">New drawer</span>
          </button>
          <button className="lcubby-btn lcubby-btn-icon" onClick={() => cubby.close()} aria-label="Close Knapsack">
            {Icon.close}
          </button>
        </div>
      </header>

      <div className="lcubby-main">
        <div ref={areaRef} className="lcubby-area">
          {cubby.status === "ready" && (
            <div className="lcubby-fit" style={{ transform: `scale(${scale})` }}>
              <Cabinet onFit={onFit} />
            </div>
          )}
        </div>
        <Inspector drawer={open} />
      </div>
      <p className="lcubby-hint">
        Click a drawer to slide it open · drag a link onto another drawer to move it · <kbd>Esc</kbd> closes
      </p>
    </div>,
    document.body,
  );
}
