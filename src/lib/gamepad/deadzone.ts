/** Stick travel inside this radius is rest. 1 is full tilt. */
export const DEFAULT_DEADZONE = 0.2;

/** Analog triggers count as pressed at this value. A resting trigger stays below it. */
export const TRIGGER_PRESS = 0.55;

export function clampAxis(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

/**
 * Radial deadzone, then rescale the live range to 0..1 so a tilt just
 * outside the zone is a small value, not a jump.
 */
export function applyDeadzone(value: number, deadzone = DEFAULT_DEADZONE): number {
  const v = clampAxis(value);
  const zone = Math.min(0.95, Math.max(0, deadzone));
  const mag = Math.abs(v);
  if (mag < zone) return 0;
  const scaled = (mag - zone) / (1 - zone);
  return Math.sign(v) * scaled;
}

export type StickDirection = "up" | "down" | "left" | "right";

/**
 * Left stick. Positive Y is down, matching the Gamepad API.
 * The larger axis wins so a diagonal still picks one focus move.
 */
export function stickDirection(x: number, y: number, deadzone = DEFAULT_DEADZONE): StickDirection | null {
  const ax = applyDeadzone(x, deadzone);
  const ay = applyDeadzone(y, deadzone);
  if (ax === 0 && ay === 0) return null;
  if (Math.abs(ay) >= Math.abs(ax)) return ay < 0 ? "up" : "down";
  return ax < 0 ? "left" : "right";
}

export type DeadzonedSticks = { leftX: number; leftY: number; rightX: number; rightY: number };

/** Both sticks, after the deadzone. The right stick is not used for navigation. */
export function deadzonedSticks(axes: ArrayLike<number>, deadzone = DEFAULT_DEADZONE): DeadzonedSticks {
  return {
    leftX: applyDeadzone(axes[0] ?? 0, deadzone),
    leftY: applyDeadzone(axes[1] ?? 0, deadzone),
    rightX: applyDeadzone(axes[2] ?? 0, deadzone),
    rightY: applyDeadzone(axes[3] ?? 0, deadzone),
  };
}
