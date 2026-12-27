import type { DeadzonedSticks } from "./deadzone.ts";
import type { GamepadAction } from "./map.ts";

/**
 * Window event for one pad action. The overlay and the remap screen
 * (a later change) listen here. The saved map is GamepadPrefs.map.
 * "duplicate" is A held on a line. It is not a separate mapped button.
 * Right-stick pan is not handled. `sticks` is the deadzoned reading.
 */
export const GAMEPAD_EVENT = "crok-gamepad";

export type GamepadEventAction = GamepadAction | "duplicate";

export type GamepadEventDetail = {
  action: GamepadEventAction;
  button: number | null;
  repeat: boolean;
  blocked: boolean;
  at: number;
  lineId: string | null;
  sticks: DeadzonedSticks;
};
