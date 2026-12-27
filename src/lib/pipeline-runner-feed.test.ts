import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  RUNNER_FEED_MAX_BODY,
  acceptRunnerFeed,
  parseRunnerFeedBody,
  runnerFeedSignature,
  runnerFeedSignatureOk,
} from "./pipeline-runner-feed.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import {
  DEFAULT_RUNNER_MAP,
  applyRunnerFeed,
  parseRunnerMap,
  runnerDisplayState,
  runnerFeedStale,
  runnerStateLabel,
  sampleRunnerBoard,
  type RunnerFeed,
} from "./pipeline-runners.ts";

const SECRET = "runner-status-test-secret";
const NOW = Date.parse("2026-12-13T23:00:00.000Z");
const TS = Math.floor(NOW / 1000);
const places = parseRunnerMap(DEFAULT_RUNNER_MAP);

function body(ts = TS, runners: unknown[] = [{ name: "crok-ci-fj", status: "active", busy: true, last_online: "2026-12-13T22:59:55Z" }]) {
  return JSON.stringify({ v: 1, ts, runners });
}
function sign(text: string, secret = SECRET) {
  return "sha256=" + runnerFeedSignature(secret, text);
}
function accept(over: Partial<Parameters<typeof acceptRunnerFeed>[0]> = {}) {
  const text = over.body ?? body();
  return acceptRunnerFeed({ secret: SECRET, body: text, signature: sign(text), nowMs: NOW, lastTs: 0, ...over });
}

test("a valid signed snapshot is accepted and keeps only the minimal fields", () => {
  const r = accept({
    body: body(TS, [{ name: "crok-ci-fj", status: "active", busy: true, last_online: "2026-12-13T22:59:55Z", token: "x", labels: ["a"] }]),
  });
  assert.equal(r.status, 200);
  if (r.status !== 200) return;
  assert.equal(r.ts, TS);
  assert.deepEqual(r.feed.runners, [{ name: "crok-ci-fj", status: "active", busy: true, lastOnline: "2026-12-13T22:59:55.000Z" }]);
  assert.equal(r.feed.receivedAt, new Date(NOW).toISOString());
});

test("a missing, malformed or wrong signature is refused", () => {
  const text = body();
  assert.equal(accept({ signature: null }).status, 401);
  assert.equal(accept({ signature: "" }).status, 401);
  assert.equal(accept({ signature: runnerFeedSignature(SECRET, text) }).status, 401, "needs the sha256= prefix");
  assert.equal(accept({ signature: "sha256=" + "0".repeat(64) }).status, 401);
  assert.equal(accept({ signature: "sha256=nothex" }).status, 401);
  assert.equal(accept({ signature: sign(text, "another-secret") }).status, 401);
  assert.equal(accept({ body: text + " ", signature: sign(text) }).status, 401, "a changed body no longer matches");
  assert.equal(runnerFeedSignatureOk("", text, sign(text)), false);
});

test("a replayed or stale snapshot is refused", () => {
  assert.equal(accept({ nowMs: NOW + 61_000 }).status, 401, "older than 60 s");
  assert.equal(accept({ nowMs: NOW - 61_000 }).status, 401, "more than 60 s in the future");
  assert.equal(accept({ nowMs: NOW + 59_000 }).status, 200);
  const first = accept();
  assert.equal(first.status, 200);
  assert.equal(accept({ lastTs: TS }).status, 409, "the same ts again");
  assert.equal(accept({ lastTs: TS + 5 }).status, 409, "an older ts");
  assert.equal(accept({ lastTs: TS - 10 }).status, 200);
});

test("an oversize body is refused before it is parsed", () => {
  const big = body(TS, [{ name: "crok-ci-fj", status: "idle", busy: false, last_online: "x".repeat(RUNNER_FEED_MAX_BODY) }]);
  assert.equal(accept({ body: big, signature: sign(big) }).status, 413);
  assert.equal(accept({ contentLength: RUNNER_FEED_MAX_BODY + 1 }).status, 413);
});

test("the endpoint is off (404) while the secret is unset, blank or CHANGE_ME", () => {
  for (const secret of [undefined, "", "   ", "CHANGE_ME", "change_me"]) {
    assert.equal(accept({ secret }).status, 404, String(secret));
  }
  assert.equal(readMetricsEnv({}).runnerStatusSecret, "");
  assert.equal(readMetricsEnv({ CROK_RUNNER_STATUS_SECRET: "CHANGE_ME" }).runnerStatusSecret, "");
  assert.equal(readMetricsEnv({ CROK_RUNNER_STATUS_SECRET: " abc " }).runnerStatusSecret, "abc");
});

test("the schema is enforced", () => {
  const bad = (text: string) => accept({ body: text, signature: sign(text) }).status;
  assert.equal(bad("not json"), 400);
  assert.equal(bad("[]"), 422);
  assert.equal(bad(JSON.stringify({ v: 2, ts: TS, runners: [] })), 422);
  assert.equal(bad(JSON.stringify({ v: 1, ts: "1", runners: [] })), 422);
  assert.equal(bad(JSON.stringify({ v: 1, ts: TS, runners: "x" })), 422);
  assert.equal(bad(body(TS, [{ name: "bad name", status: "idle", busy: false }])), 422);
  assert.equal(bad(body(TS, [{ name: "a", status: "sleeping", busy: false }])), 422);
  assert.equal(bad(body(TS, [{ name: "a", status: "idle" }])), 422);
  assert.equal(bad(body(TS, [{ name: "a", status: "idle", busy: false, last_online: 5 }])), 422);
  assert.equal(bad(body(TS, [{ name: "a", status: "idle", busy: false }, { name: "a", status: "idle", busy: false }])), 422);
  assert.equal(bad(body(TS, Array.from({ length: 33 }, (_, i) => ({ name: "r" + i, status: "idle", busy: false })))), 422);
  assert.equal(bad(body(TS, [])), 200, "an empty list is a valid snapshot");
  assert.deepEqual(parseRunnerFeedBody(body(TS, [{ name: "a", status: "idle", busy: false, last_online: "garbage" }])), {
    ok: true,
    ts: TS,
    runners: [{ name: "a", status: "idle", busy: false, lastOnline: null }],
  });
});

function feedAt(receivedMs: number, runners: RunnerFeed["runners"]): RunnerFeed {
  return { receivedAt: new Date(receivedMs).toISOString(), snapshotAt: new Date(receivedMs).toISOString(), runners };
}
const all = (state: "idle" | "active" | "offline") =>
  places.map((p) => ({ name: p.name, status: state, busy: state === "active", lastOnline: null }));

test("a fresh snapshot sets each tile to Busy, Idle or Offline and marks unlisted runners Not registered", () => {
  const feed = feedAt(NOW - 5000, [
    { name: "crok-ci-fj", status: "active", busy: true, lastOnline: null },
    { name: "crok-ci-2-fj", status: "idle", busy: false, lastOnline: null },
    { name: "crok-ci-3-fj", status: "offline", busy: false, lastOnline: null },
    { name: "crok-ci-4-fj", status: "online", busy: true, lastOnline: null },
    { name: "crok-ci-5-fj", status: "online", busy: false, lastOnline: null },
    { name: "extra-runner", status: "idle", busy: false, lastOnline: null },
  ]);
  const board = applyRunnerFeed({ board: null, feed, places, now: new Date(NOW).toISOString() });
  assert.ok(board);
  const state = Object.fromEntries(board.runners.map((r) => [r.name, r.state]));
  assert.deepEqual(state, {
    "crok-ci-fj": "busy",
    "crok-ci-2-fj": "idle",
    "crok-ci-3-fj": "offline",
    "crok-ci-4-fj": "busy",
    "crok-ci-5-fj": "idle",
    "crok-ci-6-fj": "unregistered",
    "extra-runner": "idle",
  });
  assert.equal(board.runners.find((r) => r.name === "extra-runner")?.mapped, false);
  assert.equal(board.runners.find((r) => r.name === "crok-ci-fj")?.where, "the deploy container node2");
  assert.equal(board.source, "runners");
  assert.equal(board.feed?.receivedAt, feed.receivedAt);
  assert.equal(board.note, "");
  assert.equal(runnerStateLabel("busy"), "Busy");
  assert.equal(runnerStateLabel("idle"), "Idle");
  assert.equal(runnerStateLabel("offline"), "Offline");
});

test("a snapshot older than 60 s shows every tile as Unknown (status feed stale)", () => {
  const feed = feedAt(NOW - 61_000, all("active"));
  const board = applyRunnerFeed({ board: null, feed, places, now: new Date(NOW).toISOString() });
  assert.ok(board);
  assert.equal(board.runners.length, 6);
  for (const row of board.runners) {
    assert.equal(row.state, "stale");
    assert.equal(runnerStateLabel(row.state), "Unknown (status feed stale)");
  }
  assert.match(board.note, /stale/i);
  assert.equal(board.source, "map");
  // exactly 60 s is still fresh
  const edge = applyRunnerFeed({ board: null, feed: feedAt(NOW - 60_000, all("idle")), places, now: new Date(NOW).toISOString() });
  assert.equal(edge?.runners[0]?.state, "idle");
});

test("the page turns a fresh board stale on its own clock, with no new push", () => {
  const board = applyRunnerFeed({ board: null, feed: feedAt(NOW, all("idle")), places, now: new Date(NOW).toISOString() });
  assert.ok(board);
  const row = board.runners[0];
  assert.ok(row);
  assert.equal(runnerDisplayState(row, NOW + 30_000), "idle");
  assert.equal(runnerDisplayState(row, NOW + 61_000), "stale");
  assert.equal(runnerFeedStale(board.feed, NOW + 30_000), false);
  assert.equal(runnerFeedStale(board.feed, NOW + 61_000), true);
  assert.equal(runnerFeedStale(null, NOW), false);
  assert.equal(runnerDisplayState({ state: "unknown" }, NOW), "unknown", "rows not from the feed are untouched");
});

test("the feed keeps the jobs the Live poll read, and never overrides real runner states", () => {
  const polled = sampleRunnerBoard(new Date(NOW).toISOString());
  const unread = { ...polled, source: "map" as const, runners: polled.runners.map((r) => ({ ...r, state: "unknown" as const })) };
  const merged = applyRunnerFeed({ board: unread, feed: feedAt(NOW - 1000, all("idle")), places, now: new Date(NOW).toISOString() });
  assert.deepEqual(merged?.running, polled.running);
  assert.deepEqual(merged?.recent, polled.recent);
  assert.equal(merged?.queued, polled.queued);
  assert.equal(merged?.runners[0]?.state, "idle");
  const direct = applyRunnerFeed({ board: polled, feed: feedAt(NOW, all("offline")), places, now: new Date(NOW).toISOString() });
  assert.equal(direct, polled, "a board Forgejo itself reported is left alone");
  assert.equal(applyRunnerFeed({ board: unread, feed: null, places, now: new Date(NOW).toISOString() }), unread);
  assert.equal(applyRunnerFeed({ board: null, feed: null, places, now: new Date(NOW).toISOString() }), null);
});

test("the route and the app wiring: signed, no cursor, listed as a machine path", () => {
  const route = readFileSync(new URL("../routes/api/pipeline-runner-status.ts", import.meta.url), "utf8");
  assert.match(route, /acceptRunnerFeed\(/);
  assert.match(route, /takeRate\(/);
  assert.match(route, /POST:/);
  assert.doesNotMatch(route, /GET:/);
  assert.doesNotMatch(route, /console\./);
  assert.doesNotMatch(route, /api\.cursor\.com/);
  const ingress = readFileSync(new URL("./ingress-core.ts", import.meta.url), "utf8");
  assert.match(ingress, /"\/api\/pipeline-runner-status"/);
  const gate = readFileSync(new URL("./dependencies/gate.ts", import.meta.url), "utf8");
  assert.match(gate, /src\/routes\/api\/pipeline-runner-status\.ts/);
  const tab = readFileSync(new URL("../components/pipeline-runners.tsx", import.meta.url), "utf8");
  assert.match(tab, /runnerDisplayState\(/);
  assert.doesNotMatch(tab, /refetchInterval|fetch\(/);
});

test("the pusher on the Forgejo container signs the same way the endpoint verifies", (t) => {
  const run = spawnSync("python3", [new URL("../../ops/forgejo-runner-status/push.py", import.meta.url).pathname, "--selftest"], {
    encoding: "utf8",
    env: { ...process.env, SELFTEST_TS: String(TS), SELFTEST_SECRET: SECRET },
  });
  if (run.error || run.status !== 0) {
    t.skip("python3 is not available");
    return;
  }
  const made = JSON.parse(run.stdout) as { body: string; signature: string };
  const r = acceptRunnerFeed({ secret: SECRET, body: made.body, signature: made.signature, nowMs: NOW, lastTs: 0 });
  assert.equal(r.status, 200);
  if (r.status !== 200) return;
  const byName = Object.fromEntries(r.feed.runners.map((x) => [x.name, x]));
  assert.equal(Object.keys(byName).length, 4, "the unknown status is dropped");
  assert.equal(byName["crok-ci-fj"]?.busy, true);
  assert.equal(byName["crok-ci-3-fj"]?.busy, false, "an offline runner is never busy");
  assert.equal(byName["crok-ci-4-fj"]?.status, "online");
  const tampered = acceptRunnerFeed({ secret: SECRET, body: made.body.replace("active", "idle"), signature: made.signature, nowMs: NOW, lastTs: 0 });
  assert.equal(tampered.status, 401);
});

test("the pusher never prints a secret and holds no CROK credential beyond the shared secret", () => {
  const py = readFileSync(new URL("../../ops/forgejo-runner-status/push.py", import.meta.url), "utf8");
  assert.doesNotMatch(py, /print\([^)]*(token|secret)\b[^)]*\)/i);
  assert.match(py, /mode 600/);
  const unit = readFileSync(new URL("../../ops/forgejo-runner-status/crok-runner-status.service", import.meta.url), "utf8");
  assert.match(unit, /ConditionPathExists=\/etc\/crok-runner-status\/token/);
  assert.match(unit, /NoNewPrivileges=yes/);
});
