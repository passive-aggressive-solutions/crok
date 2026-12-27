/**
 * Standard Gamepad mapping (W3C). Button indexes:
 * 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT,
 * 12 D-pad up, 13 down, 14 left, 15 right.
 * Axes 0 and 1 are the left stick. Axes 2 and 3 are the right stick.
 *
 * Duplicate is not its own button. Holding A on a line sends "duplicate".
 * A later remap screen can replace `map` and listen for GAMEPAD_EVENT.
 */

export const GAMEPAD_BUTTONS = 16;

export const GAMEPAD_ACTIONS = [
  "focusUp",
  "focusDown",
  "focusLeft",
  "focusRight",
  "activate",
  "back",
  "tabPrev",
  "tabNext",
  "qtyUp",
  "qtyDown",
  "addLine",
  "partSearch",
] as const;

export type GamepadAction = (typeof GAMEPAD_ACTIONS)[number];

export type GamepadMap = Record<GamepadAction, number>;

/** Xbox / 8BitDo / other pads that report mapping "standard". */
export const DEFAULT_GAMEPAD_MAP: GamepadMap = {
  focusUp: 12,
  focusDown: 13,
  focusLeft: 14,
  focusRight: 15,
  activate: 0,
  back: 1,
  tabPrev: 4,
  tabNext: 5,
  qtyDown: 6,
  qtyUp: 7,
  addLine: 2,
  partSearch: 3,
};

export const REPEAT_ACTIONS = new Set<GamepadAction>([
  "focusUp",
  "focusDown",
  "focusLeft",
  "focusRight",
  "qtyUp",
  "qtyDown",
]);

export function isGamepadAction(value: unknown): value is GamepadAction {
  return typeof value === "string" && (GAMEPAD_ACTIONS as readonly string[]).includes(value);
}

/** Unknown or out-of-range buttons stay on the default for that action. */
export function sanitizeGamepadMap(raw: unknown): GamepadMap {
  const map: GamepadMap = { ...DEFAULT_GAMEPAD_MAP };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return map;
  const record = raw as Record<string, unknown>;
  for (const action of GAMEPAD_ACTIONS) {
    const value = record[action];
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < GAMEPAD_BUTTONS) {
      map[action] = value;
    }
  }
  return map;
}
