import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_RUNNER_MAP,
  buildRunnerBoard,
  elapsedLabel,
  jobsFromTasks,
  parseRunnerMap,
  runnerSignature,
  runnerListFromRead,
  runnersFromApi,
  sampleRunnerBoard,
} from "./pipeline-runners.ts";
import { readMetricsEnv } from "./pipeline-env.ts";
import { CONFIG_VARS } from "../../scripts/config-registry.mjs";

test("the default map names the six Forgejo runners and where they live", () => {
  const map = parseRunnerMap(DEFAULT_RUNNER_MAP);
  assert.equal(map.length, 6);
  assert.deepEqual(map[0], { name: "crok-ci-fj", where: "the deploy container node2" });
  assert.deepEqual(map[5], { name: "crok-ci-6-fj", where: "CI container 6 node1" });
});

test("the map drops bad names, duplicates and control characters", () => {
  const map = parseRunnerMap("ok-1=CT 1 node1;bad name=x;ok-1=again;=x;noequals;ok-2=CT\u0007 2\n");
  assert.deepEqual(map, [
    { name: "ok-1", where: "CT 1 node1" },
    { name: "ok-2", where: "CT 2" },
  ]);
  assert.deepEqual(parseRunnerMap(""), []);
  assert.deepEqual(parseRunnerMap(undefined), []);
});

test("runners come from an array or a wrapped list; unknown status stays unknown", () => {
  const rows = runnersFromApi({ runners: [{ name: "a", status: "active", version: "v1" }, { name: "b", status: "weird" }, { status: "idle" }] });
  assert.deepEqual(rows, [
    { name: "a", status: "active", version: "v1" },
    { name: "b", status: "unknown", version: "" },
  ]);
  assert.equal(runnersFromApi([{ name: "c", status: "offline" }])[0]?.status, "offline");
  assert.deepEqual(runnersFromApi(null), []);
});

test("tasks become jobs with PR number, workflow label and start and end", () => {
  const jobs = jobsFromTasks({
    workflow_runs: [
      { id: 2, name: "Tests (2/3)", head_branch: "#107", status: "running", workflow_id: "ci.yml", run_started_at: "2026-12-13T16:39:59-05:00", updated_at: "2026-12-13T16:40:59-05:00" },
      { id: 3, name: "Security scan", head_branch: "main", status: "success", workflow_id: "security.yml", created_at: "2026-12-13T16:00:00-05:00", updated_at: "2026-12-13T16:09:00-05:00" },
      { id: 4, name: "Build", head_branch: "#9", status: "waiting", workflow_id: "ci.yml", created_at: "2026-12-13T16:00:00-05:00" },
      { id: 0, name: "bad" },
    ],
  });
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[0], { id: 2, workflow: "CI", job: "Tests (2/3)", prNumber: 107, branch: "", status: "running", startedAt: "2026-12-13T21:39:59.000Z", finishedAt: null });
  assert.equal(jobs[1]?.workflow, "Security");
  assert.equal(jobs[1]?.branch, "main");
  assert.equal(jobs[1]?.status, "passed");
  assert.equal(jobs[1]?.finishedAt, "2026-12-13T21:09:00.000Z");
  assert.equal(jobs[2]?.status, "queued");
  assert.equal(jobs[2]?.startedAt, null);
});

test("with a runner list, mapped runners missing from Forgejo say not registered", () => {
  const board = buildRunnerBoard({
    places: parseRunnerMap("r1=CT 1;r2=CT 2"),
    runners: [{ name: "r1", status: "active", version: "v" }, { name: "stray", status: "idle", version: "" }],
    jobs: [],
    now: "2026-12-13T22:00:00.000Z",
  });
  assert.equal(board.source, "runners");
  assert.deepEqual(board.runners.map((r) => [r.name, r.state, r.where, r.mapped]), [
    ["r1", "busy", "CT 1", true],
    ["r2", "unregistered", "CT 2", true],
    ["stray", "idle", "", false],
  ]);
  assert.equal(board.note, "");
});

test("without a runner list, tiles come from the map and the note says why", () => {
  const board = buildRunnerBoard({ places: parseRunnerMap("r1=CT 1"), runners: null, jobs: [], now: "2026-12-13T22:00:00.000Z" });
  assert.equal(board.source, "map");
  assert.equal(board.runners[0]?.state, "unknown");
  assert.match(board.note, /not readable/);
});

test("running, queued and recent jobs are split, deduplicated and limited to recent hours", () => {
  const now = "2026-12-13T22:00:00.000Z";
  const job = (id: number, status: "running" | "queued" | "passed", finishedAt: string | null) => ({ id, workflow: "CI", job: "J" + id, prNumber: 1, branch: "", status, startedAt: "2026-12-13T21:50:00.000Z", finishedAt });
  const board = buildRunnerBoard({
    places: [],
    runners: [],
    jobs: [job(1, "running", null), job(1, "running", null), job(2, "queued", null), job(3, "passed", "2026-12-13T21:58:00.000Z"), job(4, "passed", "2026-12-13T17:00:00.000Z")],
    now,
  });
  assert.equal(board.running.length, 1);
  assert.equal(board.queued, 1);
  assert.deepEqual(board.recent.map((j) => j.id), [3]);
});

test("the signature ignores the read time only", () => {
  const a = sampleRunnerBoard("2026-12-13T22:20:00.000Z");
  const b = { ...a, generatedAt: "2026-12-13T22:20:10.000Z" };
  assert.equal(runnerSignature(a), runnerSignature(b));
  assert.notEqual(runnerSignature(a), runnerSignature({ ...a, queued: 5 }));
  assert.equal(runnerSignature(null), "");
});

test("elapsed time reads like a stopwatch", () => {
  const t = Date.parse("2026-12-13T22:00:00.000Z");
  assert.equal(elapsedLabel("2026-12-13T21:59:30.000Z", t), "30s");
  assert.equal(elapsedLabel("2026-12-13T21:56:53.000Z", t), "3m 07s");
  assert.equal(elapsedLabel("2026-12-13T19:55:00.000Z", t), "2h 05m");
  assert.equal(elapsedLabel(null, t), "—");
});

test("the sample board has six runners, three running jobs and one queued", () => {
  const board = sampleRunnerBoard();
  assert.equal(board.runners.length, 6);
  assert.equal(board.running.length, 3);
  assert.equal(board.queued, 1);
  assert.ok(board.recent.length >= 4);
});

// The shape Forgejo returns for GET /orgs/{org}/actions/runners: all six runners, idle.
const orgBody = {
  runners: ["crok-ci-fj", "crok-ci-2-fj", "crok-ci-3-fj", "crok-ci-4-fj", "crok-ci-5-fj", "crok-ci-6-fj"].map((name, i) => ({
    id: i + 1,
    name,
    status: "idle",
    busy: false,
    ephemeral: false,
    version: "v6.3.1",
    labels: [{ id: 1, name: "docker", type: "custom" }],
  })),
  total_count: 6,
};

test("the organization runner list parses: six idle runners, and the tiles use them", () => {
  const { runners, note } = runnerListFromRead({ ok: true, status: 200, body: orgBody }, "org");
  assert.equal(note, "");
  assert.equal(runners?.length, 6);
  assert.ok(runners?.every((r) => r.status === "idle"));
  const board = buildRunnerBoard({ places: parseRunnerMap(DEFAULT_RUNNER_MAP), runners, runnersNote: note, jobs: [], now: "2026-12-14T20:00:00.000Z" });
  assert.equal(board.source, "runners");
  assert.equal(board.runners.length, 6);
  assert.ok(board.runners.every((t) => t.state === "idle"), "no tile stays Unknown");
});

test("a runner list read says why it is missing, for the repository and for the organization", () => {
  assert.deepEqual(runnerListFromRead(null, "repo"), { runners: null, note: "" });
  assert.deepEqual(runnerListFromRead({ ok: false, reason: "unreachable" }, "org"), { runners: null, note: "" });
  assert.deepEqual(runnerListFromRead({ ok: false, reason: "no-token" }, "org"), { runners: null, note: "" });
  const repo404 = runnerListFromRead({ ok: true, status: 404, body: null }, "repo");
  assert.equal(repo404.runners, null);
  assert.match(repo404.note, /no runner list for the repository/);
  const org404 = runnerListFromRead({ ok: true, status: 404, body: null }, "org");
  assert.match(org404.note, /no runner list for the organization/);
  const repoRefused = runnerListFromRead({ ok: false, reason: "refused" }, "repo");
  assert.match(repoRefused.note, /refused the runner list for this token/);
  const orgRefused = runnerListFromRead({ ok: false, reason: "refused" }, "org");
  assert.match(orgRefused.note, /CROK_FORGEJO_RUNNER_TOKEN/);
  assert.match(orgRefused.note, /read:organization/);
});

test("CROK_FORGEJO_RUNNER_TOKEN is optional, trimmed, and empty or CHANGE_ME counts as unset", () => {
  assert.equal(readMetricsEnv({} as NodeJS.ProcessEnv).forgejoRunnerToken, "");
  assert.equal(readMetricsEnv({ CROK_FORGEJO_RUNNER_TOKEN: "CHANGE_ME" } as NodeJS.ProcessEnv).forgejoRunnerToken, "");
  assert.equal(readMetricsEnv({ CROK_FORGEJO_RUNNER_TOKEN: "  " } as NodeJS.ProcessEnv).forgejoRunnerToken, "");
  assert.equal(readMetricsEnv({ CROK_FORGEJO_RUNNER_TOKEN: " run-secret-value\n" } as NodeJS.ProcessEnv).forgejoRunnerToken, "run-secret-value");
  const row = CONFIG_VARS.find((v: { name: string }) => v.name === "CROK_FORGEJO_RUNNER_TOKEN");
  assert.ok(row, "listed in the config registry");
  assert.equal(row.required, false);
  assert.equal(row.surface, "selfhost");
});
