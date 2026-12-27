/**
 * What CROK does when the Windows desktop drops.
 * Pure: no network, no Guacamole library, no clock.
 *
 * First failure reconnects with the same server pass.
 * The next failures reset that pass.
 * Three quick waits, then 15 seconds, then a plain stop the person can retry.
 */

export const WINDOWS_RECOVERY_QUICK = 3;
export const WINDOWS_RECOVERY_CAP = 6;
export const WINDOWS_RECOVERY_SLOW_MS = 15_000;

export const WINDOWS_OPENING = "Opening Windows…";
export const WINDOWS_RECONNECTING = "Reconnecting to Windows...";
export const WINDOWS_UNANSWERED = "The Windows machine isn't answering.";
export const WINDOWS_HANDOFF = "Windows is open in another window.";
export const WINDOWS_STALLED = "Windows paused, click to resume";
export const WINDOWS_MANUAL_PUBLIC =
  "Windows sign-in isn't configured on this server. An admin needs to turn on automatic sign-in.";

/** Marker the tunnel returns when another CROK window owns the desktop. Not a Guacamole sentence. */
export const CROK_HANDOFF_MARK = "crok-handoff";

export const GUAC_STATUS = {
  SUCCESS: 0x0000,
  UPSTREAM_TIMEOUT: 0x0202,
  UPSTREAM_ERROR: 0x0203,
  UPSTREAM_NOT_FOUND: 0x0207,
  UPSTREAM_UNAVAILABLE: 0x0208,
  SESSION_CONFLICT: 0x0209,
  SESSION_TIMEOUT: 0x020a,
  SESSION_CLOSED: 0x020b,
  CLIENT_UNAUTHORIZED: 0x0301,
  CLIENT_FORBIDDEN: 0x0302,
  CLIENT_TIMEOUT: 0x0303,
} as const;

export const WINDOWS_STEP_TEXT = {
  reconnect: "Reconnected Windows with the same pass.",
  reset: "Reset the Windows session and opened it again.",
  "gave-up": "Stopped retrying Windows because the machine is not answering.",
  handoff: "Closed a Windows view because it is open in another window.",
  paused: "Paused Windows because the browser stalled.",
} as const;

export type WindowsStep = keyof typeof WINDOWS_STEP_TEXT;
export type RecoveryHow = "reconnect" | "reset";

export type RecoveryPhase = "idle" | "connecting" | "live" | "waiting" | "gave-up" | "handed-off" | "paused" | "stalled";

export type RecoveryState = {
  phase: RecoveryPhase;
  failures: number;
};

export type RecoveryEvent =
  | { type: "start"; how: RecoveryHow }
  | { type: "connected" }
  | { type: "failed"; code: number; message: string }
  | { type: "hide" }
  | { type: "show" }
  | { type: "retry" }
  | { type: "unload" }
  | { type: "stall" }
  | { type: "resume" };

export type RecoveryAction =
  | { kind: "connect"; how: RecoveryHow }
  | { kind: "wait"; how: RecoveryHow; delayMs: number }
  | { kind: "disconnect" }
  | { kind: "stop" };

export function initialRecovery(): RecoveryState {
  return { phase: "idle", failures: 0 };
}

/** 1–3 are quick. After that the wait stays at 15 seconds. */
export function recoveryDelayMs(failureNumber: number): number {
  if (failureNumber <= 1) return 500;
  if (failureNumber === 2) return 1_000;
  if (failureNumber === 3) return 2_000;
  return WINDOWS_RECOVERY_SLOW_MS;
}

export function failureKind(input: { code: number; message: string }): "handoff" | "auth" | "down" {
  if (input.message.includes(CROK_HANDOFF_MARK)) return "handoff";
  if (input.code === GUAC_STATUS.CLIENT_UNAUTHORIZED || input.code === GUAC_STATUS.CLIENT_FORBIDDEN) return "auth";
  return "down";
}

/** Words on the pane. Empty when the desktop is up. Never color by itself. */
export function recoveryOverlay(state: RecoveryState): string | null {
  if (state.phase === "waiting") return WINDOWS_RECONNECTING;
  if (state.phase === "connecting" && state.failures > 0) return WINDOWS_RECONNECTING;
  if (state.phase === "connecting") return WINDOWS_OPENING;
  if (state.phase === "gave-up") return WINDOWS_UNANSWERED;
  if (state.phase === "handed-off") return WINDOWS_HANDOFF;
  if (state.phase === "stalled") return WINDOWS_STALLED;
  return null;
}

export function reduceRecovery(
  state: RecoveryState,
  event: RecoveryEvent,
): { state: RecoveryState; action: RecoveryAction } {
  switch (event.type) {
    case "start":
      return { state: { phase: "connecting", failures: 0 }, action: { kind: "connect", how: event.how } };
    case "connected":
      return { state: { phase: "live", failures: 0 }, action: { kind: "stop" } };
    case "hide":
      if (state.phase === "idle" || state.phase === "handed-off" || state.phase === "gave-up" || state.phase === "stalled") {
        return { state, action: { kind: "stop" } };
      }
      return { state: { phase: "paused", failures: state.failures }, action: { kind: "disconnect" } };
    case "stall":
      if (state.phase === "stalled" || state.phase === "idle" || state.phase === "handed-off" || state.phase === "gave-up") {
        return { state, action: { kind: "stop" } };
      }
      return { state: { phase: "stalled", failures: state.failures }, action: { kind: "disconnect" } };
    case "resume":
      if (state.phase !== "stalled") return { state, action: { kind: "stop" } };
      return { state: { phase: "connecting", failures: 0 }, action: { kind: "connect", how: "reset" } };
    case "unload":
      return { state: { phase: "idle", failures: 0 }, action: { kind: "disconnect" } };
    case "show":
      if (state.phase !== "paused") return { state, action: { kind: "stop" } };
      return { state: { phase: "connecting", failures: 0 }, action: { kind: "connect", how: "reset" } };
    case "retry":
      return { state: { phase: "connecting", failures: 0 }, action: { kind: "connect", how: "reset" } };
    case "failed": {
      if (
        state.phase === "paused" ||
        state.phase === "stalled" ||
        state.phase === "handed-off" ||
        state.phase === "gave-up" ||
        state.phase === "idle"
      ) {
        return { state, action: { kind: "stop" } };
      }
      if (event.code === GUAC_STATUS.SUCCESS) return { state, action: { kind: "stop" } };
      const kind = failureKind(event);
      if (kind === "handoff") {
        return { state: { phase: "handed-off", failures: state.failures }, action: { kind: "disconnect" } };
      }
      const failures = state.failures + 1;
      if (failures >= WINDOWS_RECOVERY_CAP) {
        return { state: { phase: "gave-up", failures }, action: { kind: "disconnect" } };
      }
      const how: RecoveryHow = kind === "auth" || failures > 1 ? "reset" : "reconnect";
      return {
        state: { phase: "waiting", failures },
        action: { kind: "wait", how, delayMs: recoveryDelayMs(failures) },
      };
    }
    default:
      return { state, action: { kind: "stop" } };
  }
}
