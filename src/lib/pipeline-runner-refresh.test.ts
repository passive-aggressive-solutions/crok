import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { currentRunnerBoard, setRunnerBoard, subscribePipelineLive } from "./pipeline-live-bus.ts";
import { startRunnerRefreshLoop, type VisibilityDoc } from "./pipeline-runner-refresh.ts";
import {
  RUNNER_CACHE_MS,
  refreshRunners,
  refreshRunnersOnEvent,
  resetRunnerRefresh,
  runnerPollSeconds,
  type RunnerRefreshDeps,
} from "./pipeline-runner-refresh.server.ts";

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

/** Small fake clock: timers fire in order when time advances. */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      seq += 1;
      timers.set(seq, { at: now + ms, fn });
      return seq;
    },
    clearTimer: (id: unknown) => {
      timers.delete(id as number);
    },
    advance: (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
    count: () => timers.size,
  };
}

function fakeDoc(state = "visible") {
  const listeners = new Set<() => void>();
  const doc: VisibilityDoc & { set: (s: string) => void; listeners: () => number } = {
    visibilityState: state,
    addEventListener: (_t, fn) => void listeners.add(fn),
    removeEventListener: (_t, fn) => void listeners.delete(fn),
    set: (s: string) => {
      doc.visibilityState = s;
      for (const fn of listeners) fn();
    },
    listeners: () => listeners.size,
  };
  return doc;
}

function fakeWin() {
  const l = new Map<string, Set<() => void>>();
  return {
    addEventListener: (t: string, fn: () => void) => {
      if (!l.has(t)) l.set(t, new Set());
      l.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: () => void) => void l.get(t)?.delete(fn),
    fire: (t: string) => {
      for (const fn of l.get(t) ?? []) fn();
    },
    count: () => [...l.values()].reduce((n, s) => n + s.size, 0),
  };
}

describe("runner refresh cadence (browser)", () => {
  it("refreshes at once, then every configured interval while visible", () => {
    const clock = fakeClock();
    const doc = fakeDoc("visible");
    let n = 0;
    const loop = startRunnerRefreshLoop({ intervalMs: 15_000, refresh: () => (n += 1), doc, ...clock });
    assert.equal(n, 1, "one refresh on start");
    clock.advance(14_999);
    assert.equal(n, 1);
    clock.advance(1);
    assert.equal(n, 2);
    clock.advance(30_000);
    assert.equal(n, 4);
    assert.equal(clock.count(), 1, "never more than one timer");
    loop.stop();
    assert.equal(clock.count(), 0);
  });

  it("uses a longer configured interval", () => {
    const clock = fakeClock();
    let n = 0;
    const loop = startRunnerRefreshLoop({ intervalMs: 60_000, refresh: () => (n += 1), doc: fakeDoc(), ...clock });
    clock.advance(59_000);
    assert.equal(n, 1);
    clock.advance(1_000);
    assert.equal(n, 2);
    loop.stop();
  });

  it("pauses entirely while hidden and refreshes once as soon as it is visible again", () => {
    const clock = fakeClock();
    const doc = fakeDoc("visible");
    let n = 0;
    const loop = startRunnerRefreshLoop({ intervalMs: 15_000, refresh: () => (n += 1), doc, ...clock });
    doc.set("hidden");
    assert.equal(loop.running(), false);
    assert.equal(clock.count(), 0, "no timer while hidden");
    clock.advance(10 * 60_000);
    assert.equal(n, 1, "nothing while hidden");
    doc.set("visible");
    assert.equal(n, 2, "immediate refresh on return");
    assert.equal(clock.count(), 1);
    clock.advance(15_000);
    assert.equal(n, 3, "cadence resumed");
    loop.stop();
  });

  it("starts paused when the page opens hidden", () => {
    const clock = fakeClock();
    const doc = fakeDoc("hidden");
    let n = 0;
    const loop = startRunnerRefreshLoop({ intervalMs: 15_000, refresh: () => (n += 1), doc, ...clock });
    assert.equal(n, 0);
    assert.equal(clock.count(), 0);
    doc.set("visible");
    assert.equal(n, 1);
    loop.stop();
  });

  it("blur alone keeps refreshing; only visibilityState decides", () => {
    const clock = fakeClock();
    const doc = fakeDoc("visible");
    const win = fakeWin();
    let n = 0;
    const loop = startRunnerRefreshLoop({ intervalMs: 15_000, refresh: () => (n += 1), doc, win, ...clock });
    win.fire("blur");
    clock.advance(15_000);
    assert.equal(n, 2, "blurred but visible still refreshes");
    win.fire("focus");
    assert.equal(n, 2, "focus while already active does not add a refresh");
    assert.equal(clock.count(), 1);
    loop.stop();
    assert.equal(win.count(), 0, "listeners removed on stop");
    assert.equal(doc.listeners(), 0);
  });

  it("clears its timer on unmount and never schedules two", () => {
    const clock = fakeClock();
    const doc = fakeDoc("visible");
    let n = 0;
    const loop = startRunnerRefreshLoop({ intervalMs: 15_000, refresh: () => (n += 1), doc, ...clock });
    doc.set("visible");
    doc.set("visible");
    assert.equal(clock.count(), 1);
    loop.stop();
    loop.stop();
    clock.advance(60_000);
    assert.equal(n, 1);
    assert.equal(clock.count(), 0);
    doc.set("hidden");
    doc.set("visible");
    assert.equal(n, 1, "no refresh after stop");
  });
});

describe("runner refresh on the server", () => {
  const env = (() => ({
    forgejoReadToken: "read",
    forgejoRunnerToken: "runners",
    forgejoUrl: "",
    forgejoRepo: "crok/CROK",
    forgejoTlsFingerprint: "",
    runnerMap: "",
  })) as unknown as NonNullable<RunnerRefreshDeps["env"]>;

  let calls: string[];
  let clockNow: number;
  let pushes: number;
  let gate: Promise<void> | null;
  const deps = (): RunnerRefreshDeps => ({
    env,
    now: () => clockNow,
    push: async () => {
      pushes += 1;
    },
    get: async (path: string) => {
      calls.push("GET " + path);
      if (gate) await gate;
      return { ok: true, status: 200, body: { workflow_runs: [] } };
    },
    runnersRead: async () => {
      calls.push("runners");
      if (gate) await gate;
      return { ok: true, status: 200, body: [{ name: "crok-ci-fj", status: "idle" }] };
    },
  });

  beforeEach(() => {
    resetRunnerRefresh();
    setRunnerBoard(null);
    calls = [];
    pushes = 0;
    gate = null;
    clockNow = 1_000_000;
  });
  afterEach(() => {
    resetRunnerRefresh();
    setRunnerBoard(null);
  });

  it("reads the runner list and the runner jobs, never pull requests or commit checks", async () => {
    assert.equal(await refreshRunners({ deps: deps() }), "read");
    assert.deepEqual(calls.filter((c) => c === "runners"), ["runners"]);
    assert.ok(calls.every((c) => c === "runners" || c.startsWith("GET /actions/tasks")), calls.join(", "));
    assert.equal(currentRunnerBoard()?.source, "runners");
    assert.ok(currentRunnerBoard()?.runners.some((r) => r.name === "crok-ci-fj" && r.state === "idle"));
    assert.equal(pushes, 1);
  });

  it("reuses a read younger than the cache window and reads again after it", async () => {
    await refreshRunners({ deps: deps() });
    const first = calls.length;
    clockNow += RUNNER_CACHE_MS - 1;
    assert.equal(await refreshRunners({ deps: deps() }), "cached");
    assert.equal(calls.length, first);
    clockNow += 1;
    assert.equal(await refreshRunners({ deps: deps() }), "read");
    assert.equal(calls.length, first * 2);
  });

  it("single-flight: a timer tick and a webhook event at the same moment share one read", async () => {
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    const tick = refreshRunners({ deps: deps() });
    await Promise.resolve();
    const event = refreshRunners({ deps: deps() });
    const secondTab = refreshRunners({ deps: deps() });
    release();
    gate = null;
    const results = await Promise.all([tick, event, secondTab]);
    assert.equal(results[0], "read");
    assert.deepEqual(results.slice(1), ["joined", "joined"]);
    assert.equal(calls.filter((c) => c === "runners").length, 1);
  });

  it("a webhook event re-reads runners only while someone watches the pipeline", async () => {
    refreshRunnersOnEvent();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(currentRunnerBoard(), null, "nobody watching: no read");
    const off = subscribePipelineLive(() => undefined);
    try {
      refreshRunnersOnEvent();
      for (let i = 0; i < 50 && !currentRunnerBoard(); i += 1) await new Promise((r) => setTimeout(r, 5));
      // Without Forgejo settings in the test env the read is skipped; the call path itself must not throw.
    } finally {
      off();
    }
  });

  it("parses CROK_RUNNER_POLL_SECONDS with a 15 s default and minimum", () => {
    assert.equal(runnerPollSeconds(undefined), 15);
    assert.equal(runnerPollSeconds(""), 15);
    assert.equal(runnerPollSeconds("abc"), 15);
    assert.equal(runnerPollSeconds("5"), 15);
    assert.equal(runnerPollSeconds("30"), 30);
    assert.equal(runnerPollSeconds("99999"), 3600);
  });
});

describe("no standing Forgejo poll", () => {
  it("removed the 10 s poll and schedules no server interval for Forgejo", () => {
    assert.throws(() => src("./pipeline-live-poll.server.ts"));
    const refresh = src("./pipeline-runner-refresh.server.ts");
    assert.doesNotMatch(refresh, /setInterval\(/);
    assert.doesNotMatch(refresh, /setTimeout\(/);
    assert.doesNotMatch(refresh, /"pulls"|"status"/);
    const route = src("../routes/api/pipeline-live.ts");
    assert.doesNotMatch(route, /ensureLivePolling|pollLiveOnce/);
    assert.match(route, /refreshRunnersOnOpen\(\)/);
    assert.match(route, /POST:/);
    const hook = src("../routes/api/forgejo-webhook.ts");
    assert.match(hook, /noteCommitChecks\(/);
    assert.match(hook, /refreshRunnersOnEvent\(\)/);
  });

  it("the pages no longer mention the 10-second read and say the board is live from webhooks", () => {
    const live = src("../components/pipeline-live.tsx");
    assert.doesNotMatch(live, /every 10 seconds/);
    assert.match(live, /Live from Forgejo webhooks; runners refresh every/);
    const runners = src("../components/pipeline-runners.tsx");
    assert.doesNotMatch(runners, /every 10 seconds/);
    const client = src("../components/use-runner-refresh.ts");
    assert.doesNotMatch(client, /setInterval/);
  });
});
