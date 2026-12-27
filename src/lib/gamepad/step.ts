import { TRIGGER_PRESS, stickDirection, type StickDirection } from "./deadzone.ts";
import { REPEAT_DELAY_MS, REPEAT_EVERY_MS, pressEdge } from "./edges.ts";
import {
  GAMEPAD_ACTIONS,
  GAMEPAD_BUTTONS,
  REPEAT_ACTIONS,
  type GamepadAction,
  type GamepadMap,
} from "./map.ts";

export type PadFrame = {
  mapping: string;
  buttons: { pressed: boolean; value: number }[];
  axes: number[];
};

export type Emitted = {
  action: GamepadAction;
  button: number | null;
  repeat: boolean;
  long: boolean;
};

export type StepState = {
  armed: boolean;
  held: boolean[];
  heldAt: number[];
  firedAt: number[];
  longDone: boolean[];
  stick: StickDirection | null;
  stickAt: number;
  stickFiredAt: number;
};

const STICK_ACTION: Record<StickDirection, GamepadAction> = {
  up: "focusUp",
  down: "focusDown",
  left: "focusLeft",
  right: "focusRight",
};

export function freshStepState(): StepState {
  return {
    armed: false,
    held: Array(GAMEPAD_BUTTONS).fill(false),
    heldAt: Array(GAMEPAD_BUTTONS).fill(0),
    firedAt: Array(GAMEPAD_BUTTONS).fill(0),
    longDone: Array(GAMEPAD_BUTTONS).fill(false),
    stick: null,
    stickAt: 0,
    stickFiredAt: 0,
  };
}

export function buttonDown(buttons: PadFrame["buttons"], index: number): boolean {
  const button = buttons[index];
  if (!button) return false;
  return button.pressed || button.value >= TRIGGER_PRESS;
}

function copyState(state: StepState): StepState {
  return {
    armed: state.armed,
    held: state.held.slice(),
    heldAt: state.heldAt.slice(),
    firedAt: state.firedAt.slice(),
    longDone: state.longDone.slice(),
    stick: state.stick,
    stickAt: state.stickAt,
    stickFiredAt: state.stickFiredAt,
  };
}

/** Copy the live buttons into state without emitting. Used when the tab wakes. */
export function settleStep(prev: StepState, frame: PadFrame, now: number): StepState {
  if (frame.mapping !== "standard") return prev;
  const state = copyState(prev);
  for (let i = 0; i < GAMEPAD_BUTTONS; i++) {
    const down = buttonDown(frame.buttons, i);
    state.held[i] = down;
    if (down) {
      state.heldAt[i] = prev.held[i] ? prev.heldAt[i] : now;
      state.firedAt[i] = now;
    } else {
      state.longDone[i] = false;
    }
  }
  state.stick = stickDirection(frame.axes[0] ?? 0, frame.axes[1] ?? 0);
  state.stickAt = now;
  state.stickFiredAt = now;
  return state;
}

/**
 * One animation frame. Nothing is emitted until a button goes down (sticks
 * alone do not arm the pad). Only mapping "standard" is read.
 */
export function stepGamepad(prev: StepState, frame: PadFrame, now: number, map: GamepadMap): { state: StepState; actions: Emitted[] } {
  if (frame.mapping !== "standard") return { state: prev, actions: [] };
  const down = Array.from({ length: GAMEPAD_BUTTONS }, (_, i) => buttonDown(frame.buttons, i));
  const rising = down.some((pressed, i) => pressed && !prev.held[i]);
  if (!prev.armed && !rising) return { state: prev, actions: [] };

  const state = copyState(prev);
  state.armed = true;
  const actions: Emitted[] = [];
  const seen = new Set<GamepadAction>();

  function push(action: GamepadAction, button: number | null, repeat: boolean, long: boolean) {
    if (seen.has(action)) return;
    seen.add(action);
    actions.push({ action, button, repeat, long });
  }

  for (const action of GAMEPAD_ACTIONS) {
    const index = map[action];
    if (!Number.isInteger(index) || index < 0 || index >= GAMEPAD_BUTTONS) continue;
    const edge = pressEdge({
      wasDown: prev.held[index] === true,
      down: down[index] === true,
      heldMs: now - prev.heldAt[index],
      sinceFireMs: now - prev.firedAt[index],
      longSent: prev.longDone[index] === true,
      repeat: REPEAT_ACTIONS.has(action),
      defer: action === "activate",
    });
    if (edge === "long") state.longDone[index] = true;
    if (edge === "down") push(action, index, false, false);
    else if (edge === "repeat") push(action, index, true, false);
    else if (edge === "long") push(action, index, false, true);
    else if (edge === "release-short") push(action, index, false, false);
    if (edge === "down" || edge === "repeat") state.firedAt[index] = now;
  }

  for (let i = 0; i < GAMEPAD_BUTTONS; i++) {
    if (down[i]) {
      if (!prev.held[i]) state.heldAt[i] = now;
      state.held[i] = true;
    } else {
      state.held[i] = false;
      state.longDone[i] = false;
    }
  }

  const stick = stickDirection(frame.axes[0] ?? 0, frame.axes[1] ?? 0);
  if (!stick) {
    state.stick = null;
  } else if (stick !== prev.stick) {
    state.stick = stick;
    state.stickAt = now;
    state.stickFiredAt = now;
    push(STICK_ACTION[stick], null, false, false);
  } else {
    const heldMs = now - prev.stickAt;
    const sinceFireMs = now - prev.stickFiredAt;
    if (heldMs >= REPEAT_DELAY_MS && sinceFireMs >= REPEAT_EVERY_MS) {
      state.stickFiredAt = now;
      push(STICK_ACTION[stick], null, true, false);
    }
  }

  return { state, actions };
}
