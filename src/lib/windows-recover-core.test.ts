import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CROK_HANDOFF_MARK,
  GUAC_STATUS,
  WINDOWS_HANDOFF,
  WINDOWS_RECONNECTING,
  WINDOWS_RECOVERY_CAP,
  WINDOWS_RECOVERY_SLOW_MS,
  WINDOWS_UNANSWERED,
  failureKind,
  initialRecovery,
  recoveryDelayMs,
  recoveryOverlay,
  reduceRecovery,
  WINDOWS_STALLED,
  type RecoveryState,
} from "./windows-recover-core.ts";

const down = { type: "failed" as const, code: GUAC_STATUS.UPSTREAM_UNAVAILABLE, message: "The remote desktop server is currently unreachable." };
const auth = { type: "failed" as const, code: GUAC_STATUS.CLIENT_UNAUTHORIZED, message: "Permission denied." };
const handoff = { type: "failed" as const, code: GUAC_STATUS.SESSION_CONFLICT, message: CROK_HANDOFF_MARK };

function failUntil(start: RecoveryState, event: typeof down) {
  const seen: string[] = [];
  let state = start;
  for (let i = 0; i < 12; i++) {
    const next = reduceRecovery(state, event);
    seen.push(`${next.state.phase}:${next.action.kind}:${"how" in next.action ? next.action.how : ""}:${"delayMs" in next.action ? next.action.delayMs : ""}`);
    state = next.state;
    if (state.phase === "gave-up" || state.phase === "handed-off") return { state, seen, action: next.action };
  }
  throw new Error(`did not stop: ${seen.join(" | ")}`);
}

describe("Windows recovery", () => {
  it("reconnects with the same pass, then resets, then stops for a manual retry", () => {
    let step = reduceRecovery(initialRecovery(), { type: "start", how: "reset" });
    assert.equal(step.action.kind, "connect");
    assert.equal(step.state.phase, "connecting");
    step = reduceRecovery(step.state, { type: "connected" });
    assert.equal(step.state.phase, "live");
    assert.equal(recoveryOverlay(step.state), null);

    step = reduceRecovery(step.state, down);
    assert.equal(step.state.phase, "waiting");
    assert.deepEqual(step.action, { kind: "wait", how: "reconnect", delayMs: 500 });
    assert.equal(recoveryOverlay(step.state), WINDOWS_RECONNECTING);

    step = reduceRecovery(step.state, { type: "failed", code: GUAC_STATUS.UPSTREAM_TIMEOUT, message: "" });
    assert.deepEqual(step.action, { kind: "wait", how: "reset", delayMs: 1_000 });

    step = reduceRecovery(step.state, { type: "failed", code: GUAC_STATUS.SESSION_TIMEOUT, message: "" });
    assert.deepEqual(step.action, { kind: "wait", how: "reset", delayMs: 2_000 });

    step = reduceRecovery(step.state, down);
    assert.deepEqual(step.action, { kind: "wait", how: "reset", delayMs: WINDOWS_RECOVERY_SLOW_MS });

    const rest = failUntil(step.state, down);
    assert.equal(rest.state.phase, "gave-up");
    assert.equal(rest.state.failures, WINDOWS_RECOVERY_CAP);
    assert.equal(recoveryOverlay(rest.state), WINDOWS_UNANSWERED);
    assert.equal(rest.action.kind, "disconnect");

    const again = reduceRecovery(rest.state, down);
    assert.equal(again.state.phase, "gave-up");
    assert.equal(again.action.kind, "stop");

    const manual = reduceRecovery(rest.state, { type: "retry" });
    assert.equal(manual.state.phase, "connecting");
    assert.equal(manual.state.failures, 0);
    assert.deepEqual(manual.action, { kind: "connect", how: "reset" });
  });

  it("a dead pass skips the same-pass retry", () => {
    const live = reduceRecovery(initialRecovery(), { type: "connected" }).state;
    const step = reduceRecovery(live, auth);
    assert.deepEqual(step.action, { kind: "wait", how: "reset", delayMs: 500 });
    assert.equal(failureKind(auth), "auth");
    assert.equal(failureKind({ code: GUAC_STATUS.CLIENT_FORBIDDEN, message: "" }), "auth");
    assert.equal(failureKind(down), "down");
  });

  it("a second window hands off and does not keep retrying", () => {
    const live = reduceRecovery(initialRecovery(), { type: "connected" }).state;
    const step = reduceRecovery(live, handoff);
    assert.equal(step.state.phase, "handed-off");
    assert.equal(step.action.kind, "disconnect");
    assert.equal(recoveryOverlay(step.state), WINDOWS_HANDOFF);
    const again = reduceRecovery(step.state, down);
    assert.equal(again.state.phase, "handed-off");
    assert.equal(again.action.kind, "stop");
    const manual = reduceRecovery(step.state, { type: "retry" });
    assert.deepEqual(manual.action, { kind: "connect", how: "reset" });
  });

  it("hides by disconnecting, and coming back starts a fresh session", () => {
    const live = reduceRecovery(initialRecovery(), { type: "connected" }).state;
    const hidden = reduceRecovery(live, { type: "hide" });
    assert.equal(hidden.state.phase, "paused");
    assert.equal(hidden.action.kind, "disconnect");
    const ignored = reduceRecovery(hidden.state, down);
    assert.equal(ignored.action.kind, "stop");
    const back = reduceRecovery(hidden.state, { type: "show" });
    assert.deepEqual(back.action, { kind: "connect", how: "reset" });
    const gone = reduceRecovery(live, { type: "unload" });
    assert.equal(gone.action.kind, "disconnect");
  });

  it("pauses after a stall and resumes only from that pause", () => {
    const live = reduceRecovery(initialRecovery(), { type: "connected" }).state;
    const stalled = reduceRecovery(live, { type: "stall" });
    assert.equal(stalled.state.phase, "stalled");
    assert.equal(stalled.action.kind, "disconnect");
    assert.equal(recoveryOverlay(stalled.state), WINDOWS_STALLED);
    const shown = reduceRecovery(stalled.state, { type: "show" });
    assert.equal(shown.action.kind, "stop");
    assert.equal(shown.state.phase, "stalled");
    const again = reduceRecovery(stalled.state, { type: "resume" });
    assert.deepEqual(again.action, { kind: "connect", how: "reset" });
    const idle = reduceRecovery(initialRecovery(), { type: "resume" });
    assert.equal(idle.action.kind, "stop");
  });

  it("waits 500, 1000, 2000, then 15 seconds", () => {
    assert.deepEqual([1, 2, 3, 4, 5].map(recoveryDelayMs), [500, 1_000, 2_000, 15_000, 15_000]);
  });
});
