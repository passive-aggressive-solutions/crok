import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Tiny dependency-free animation helpers. They write straight to a CSS custom
 * property on an element (no React re-render per frame), and CSS `calc()` turns
 * that number into transforms, shadows and light. Uses the rAF timestamp, so it is
 * frame-rate independent and can be driven by a fake clock in tests.
 */
export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
}

/** Slightly under-damped: overshoots ~10% then settles. */
export const SPRING_OPEN: SpringConfig = { stiffness: 210, damping: 15 };
/** Near-critical: closes fast with a tiny settle. */
export const SPRING_CLOSE: SpringConfig = { stiffness: 260, damping: 27 };
export const SPRING_SOFT: SpringConfig = { stiffness: 60, damping: 14 };

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

interface Sim {
  x: number;
  v: number;
  target: number;
  raf: number;
  last: number;
}

/** Drive `--name` toward `target` with a damped spring. */
export function useSpringVar(
  ref: RefObject<HTMLElement | null>,
  name: string,
  target: number,
  cfg: SpringConfig | ((goingUp: boolean) => SpringConfig),
  reduced: boolean,
  initial = target,
) {
  const sim = useRef<Sim>({ x: initial, v: 0, target: initial, raf: 0, last: 0 });
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;

  useEffect(() => {
    const s = sim.current;
    const el = ref.current;
    if (!el) return;
    const write = () => el.style.setProperty(name, s.x.toFixed(4));
    const goingUp = target > s.target;
    s.target = target;
    cancelAnimationFrame(s.raf);
    if (reduced) {
      s.x = target;
      s.v = 0;
      write();
      return;
    }
    const c = typeof cfgRef.current === "function" ? cfgRef.current(goingUp) : cfgRef.current;
    const m = c.mass ?? 1;
    s.last = 0;
    const tick = (ts: number) => {
      const dt = s.last ? Math.min(ts - s.last, 40) / 1000 : 1 / 60;
      s.last = ts;
      const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const a = (-c.stiffness * (s.x - s.target) - c.damping * s.v) / m;
        s.v += a * h;
        s.x += s.v * h;
      }
      if (Math.abs(s.x - s.target) < 0.0004 && Math.abs(s.v) < 0.004) {
        s.x = s.target;
        s.v = 0;
        write();
        return;
      }
      write();
      s.raf = requestAnimationFrame(tick);
    };
    s.raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(s.raf);
  }, [ref, name, target, reduced]);

  // Make sure the first paint has a value.
  useEffect(() => {
    ref.current?.style.setProperty(name, sim.current.x.toFixed(4));
  }, [ref, name]);
}

export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
export const easeInCubic = (t: number) => t * t * t;

/** One-shot timed tween of a CSS var. Returns a cancel function. */
export function tweenVar(
  el: HTMLElement,
  name: string,
  from: number,
  to: number,
  ms: number,
  ease: (t: number) => number,
  done?: () => void,
): () => void {
  let raf = 0;
  let start = 0;
  el.style.setProperty(name, String(from));
  const tick = (ts: number) => {
    if (!start) start = ts;
    const t = Math.min(1, (ts - start) / ms);
    el.style.setProperty(name, (from + (to - from) * ease(t)).toFixed(4));
    if (t < 1) raf = requestAnimationFrame(tick);
    else done?.();
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}
