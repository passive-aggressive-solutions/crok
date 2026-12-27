/**
 * Pure motion math for the crok kettle. The SVG writes transforms from refs;
 * nothing here touches the DOM, so a pointer move never re-renders the page.
 */

export type KettleFace =
  | "idle"
  | "point"
  | "celebrate"
  | "steam"
  | "thinking"
  | "confused"
  | "warning"
  | "proud"
  | "sleepy";

export type NudgeMood = "warning" | "proud" | null;

export type Point = { x: number; y: number };
export type Box = { left: number; top: number; width: number; height: number };

export const VIEW_W = 96;
export const VIEW_H = 96;

export const EYE_LEFT = { cx: 39, cy: 58, rx: 5.8, ry: 6.4 } as const;
export const EYE_RIGHT = { cx: 57, cy: 58, rx: 5.8, ry: 6.4 } as const;
export const EYE_MID = { x: 48, y: 58 } as const;
export const PUPIL_R = 2.55;

/** Pupil travel stays inside the eye: radius minus the pupil, with a hair of rim. */
export const PUPIL_MAX = { x: 2.9, y: 3.5 } as const;

/** ViewBox distance from the eye center that pushes a pupil to the rim. */
export const POINTER_REACH = 34;

export const PUPIL_FOLLOW = 0.2;

export const BLINK_GAP_MIN_MS = 3_000;
export const BLINK_GAP_MAX_MS = 7_000;
export const BLINK_HALF_MS = 110;

/** No pointer or keyboard activity for this long and an idle kettle gets sleepy. */
export const SLEEPY_AFTER_MS = 120_000;

export const HELPER_ANIMATE_CACHE = "crok.helper.animate.v1";

export function helperAnimateCacheKey(userId: string): string {
  return `${HELPER_ANIMATE_CACHE}:${userId}`;
}

export function parseAnimateCache(raw: string | null): boolean | null {
  if (raw === "0") return false;
  if (raw === "1") return true;
  return null;
}

export type FacePose = {
  look: Point;
  left: Point;
  right: Point;
  /** 0 open, 1 covered. Sleepy and proud rest part-way down. */
  lid: number;
  /** False: hold the pose. True: follow the pointer, or a glance target. */
  track: boolean;
};

const ZERO: Point = { x: 0, y: 0 };

export function facePose(face: KettleFace): FacePose {
  switch (face) {
    case "thinking":
      return {
        look: { x: PUPIL_MAX.x * 0.72, y: -PUPIL_MAX.y * 0.82 },
        left: ZERO,
        right: ZERO,
        lid: 0.06,
        track: false,
      };
    case "confused":
      return {
        look: { x: 0.2, y: 0.35 },
        left: { x: 1.15, y: 0.15 },
        right: { x: -1.25, y: -1.05 },
        lid: 0,
        track: false,
      };
    case "warning":
      return { look: { x: 0, y: -0.45 }, left: ZERO, right: ZERO, lid: 0.1, track: false };
    case "proud":
      return { look: { x: 0.15, y: -0.7 }, left: ZERO, right: ZERO, lid: 0.3, track: false };
    case "sleepy":
      return { look: { x: 0, y: PUPIL_MAX.y * 0.45 }, left: ZERO, right: ZERO, lid: 0.72, track: false };
    case "celebrate":
      return { look: ZERO, left: ZERO, right: ZERO, lid: 0, track: false };
    default:
      return { look: ZERO, left: ZERO, right: ZERO, lid: 0, track: true };
  }
}

/** Keep a pupil inside the eye ellipse. Non-finite input rests at the center. */
export function clampToEye(x: number, y: number, maxX = PUPIL_MAX.x, maxY = PUPIL_MAX.y): Point {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(maxX > 0) || !(maxY > 0)) return { x: 0, y: 0 };
  const nx = x / maxX;
  const ny = y / maxY;
  const mag = Math.hypot(nx, ny);
  if (mag <= 1) return { x, y };
  return { x: (nx / mag) * maxX, y: (ny / mag) * maxY };
}

export function damp(current: number, target: number, factor = PUPIL_FOLLOW): number {
  if (!Number.isFinite(current)) return Number.isFinite(target) ? target : 0;
  if (!Number.isFinite(target)) return current;
  const f = Math.min(1, Math.max(0, factor));
  return current + (target - current) * f;
}

/** Pointer position in client pixels, mapped into pupil space and clamped. */
export function pointerToPupil(svg: Box, pointer: Point, max = PUPIL_MAX): Point {
  if (!(svg.width > 0) || !(svg.height > 0)) return { x: 0, y: 0 };
  const sx = ((pointer.x - svg.left) / svg.width) * VIEW_W;
  const sy = ((pointer.y - svg.top) / svg.height) * VIEW_H;
  const dx = sx - EYE_MID.x;
  const dy = sy - EYE_MID.y;
  return clampToEye((dx / POINTER_REACH) * max.x, (dy / POINTER_REACH) * max.y, max.x, max.y);
}

/**
 * Look from the kettle's box toward a target (tour anchor or field hint).
 * The vector sits on the eye rim so a far target still reads as a glance.
 */
export function glanceVector(from: Box, target: Point, max = PUPIL_MAX): Point {
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  const len = Math.hypot(dx, dy);
  if (!(len > 0.5)) return { x: 0, y: 0 };
  return clampToEye((dx / len) * max.x, (dy / len) * max.y, max.x, max.y);
}

export function aimPupils(opts: {
  motion: boolean;
  face: KettleFace;
  pointer: Point | null;
  glance: Point | null;
}): { left: Point; right: Point; lid: number } {
  const pose = facePose(opts.face);
  const base = !opts.motion || !pose.track ? pose.look : (opts.glance ?? opts.pointer ?? pose.look);
  return {
    left: clampToEye(base.x + pose.left.x, base.y + pose.left.y),
    right: clampToEye(base.x + pose.right.x, base.y + pose.right.y),
    lid: pose.lid,
  };
}

export function eyeLidTop(eye: { cy: number; ry: number }): number {
  return eye.cy - eye.ry;
}

/** Scale an eyelid down from the top of the eye. 0 is open, 1 is shut. */
export function lidTransform(cx: number, top: number, amount: number): string {
  const a = Math.min(1, Math.max(0, Number.isFinite(amount) ? amount : 0));
  return `translate(${cx} ${top}) scale(1 ${a}) translate(${-cx} ${-top})`;
}

export function lidWithBlink(rest: number, blink: number, motion: boolean): number {
  const base = Math.min(1, Math.max(0, Number.isFinite(rest) ? rest : 0));
  if (!motion) return base;
  const b = Math.min(1, Math.max(0, Number.isFinite(blink) ? blink : 0));
  return base + (1 - base) * b;
}

/** `unit` is 0..1. Out of range clamps so a blink never lands outside 3–7s. */
export function blinkGapMs(unit: number): number {
  const t = Number.isFinite(unit) ? Math.min(1, Math.max(0, unit)) : 0;
  return BLINK_GAP_MIN_MS + t * (BLINK_GAP_MAX_MS - BLINK_GAP_MIN_MS);
}

/** 0 open, 1 shut. `elapsed` is milliseconds since the lids started closing. */
export function blinkClosed(elapsedMs: number, half = BLINK_HALF_MS): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0 || elapsedMs >= half * 2) return 0;
  if (elapsedMs < half) return elapsedMs / half;
  return (half * 2 - elapsedMs) / half;
}

export type BlinkState = { nextAt: number; startedAt: number | null };

export function startBlinkClock(now: number, unit: number): BlinkState {
  return { nextAt: now + blinkGapMs(unit), startedAt: null };
}

/**
 * Advance a blink clock. `unit` is consumed only when a blink finishes,
 * to schedule the next gap. Call once per frame.
 */
export function stepBlink(state: BlinkState, now: number, unit: number, half = BLINK_HALF_MS): { state: BlinkState; closed: number } {
  if (state.startedAt != null) {
    const elapsed = now - state.startedAt;
    if (elapsed >= half * 2) {
      return { state: { nextAt: now + blinkGapMs(unit), startedAt: null }, closed: 0 };
    }
    return { state, closed: blinkClosed(elapsed, half) };
  }
  if (now >= state.nextAt) {
    return { state: { nextAt: state.nextAt, startedAt: now }, closed: 0 };
  }
  return { state, closed: 0 };
}

export function kettleMotionEnabled(opts: { animate: boolean; reduced: boolean; hidden: boolean }): boolean {
  return opts.animate && !opts.reduced && !opts.hidden;
}

export function asleepAfter(idleMs: number, canSleep: boolean): boolean {
  return canSleep && Number.isFinite(idleMs) && idleMs >= SLEEPY_AFTER_MS;
}

export type HelperView = "closed" | "menu" | "greet" | "tour";

export function canDriftAsleep(opts: {
  view: HelperView;
  scripted: KettleFace;
  nudgeShowing: boolean;
  hint: boolean;
  motion: boolean;
}): boolean {
  return opts.motion && opts.view === "closed" && opts.scripted === "idle" && !opts.nudgeShowing && !opts.hint;
}

/**
 * Which face to paint. Tour waiting still steams. Important nudges warn.
 * A finished estimate that's ready to print looks proud. Idle long enough
 * and the kettle gets sleepy, unless it is already saying something.
 */
export function resolveKettleFace(opts: {
  view: HelperView;
  scripted: KettleFace;
  waiting: boolean;
  nudgeMood: NudgeMood;
  nudgeShowing: boolean;
  asleep: boolean;
  hint: boolean;
  /** A local answer is in flight. The kettle looks aside until it lands. */
  asking?: boolean;
}): KettleFace {
  if (opts.view === "tour") return opts.waiting ? "steam" : opts.scripted;
  if (opts.asking) return "thinking";
  if (opts.scripted === "celebrate" || opts.scripted === "confused") return opts.scripted;
  if (opts.nudgeShowing && opts.nudgeMood === "warning") return "warning";
  if (opts.nudgeShowing && opts.nudgeMood === "proud") return "proud";
  if (opts.asleep && opts.view === "closed" && opts.scripted === "idle" && !opts.hint && !opts.nudgeShowing) return "sleepy";
  return opts.scripted;
}
