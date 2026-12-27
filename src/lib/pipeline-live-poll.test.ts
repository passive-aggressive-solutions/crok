import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_STAGES, buildLiveBoard, draftFromDeployBuild, type LiveDraft } from "./pipeline-live-core.ts";
import { draftsFromPulls, draftsFromTasks, taskStatus } from "./pipeline-live-poll.ts";

const NOW = Date.parse("2026-12-08T15:00:00.000Z");
const HEAD = "a".repeat(40);
const MERGE = "b".repeat(40);

const PULLS = [
  {
    number: 58,
    title: "Fix the thing",
    created_at: "2026-12-08T14:00:00Z",
    updated_at: "2026-12-08T14:30:00Z",
    merged: true,
    merged_at: "2026-12-08T14:30:00Z",
    closed_at: "2026-12-08T14:30:00Z",
    merge_commit_sha: MERGE,
    head: { ref: "sbot/fix-thing", sha: HEAD },
  },
  { number: 9, title: "ancient", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", head: { ref: "old", sha: "c".repeat(40) } },
];

function task(id: number, name: string, ref: string, sha: string, status: string, start: string, end: string) {
  return { id, name, head_branch: ref, head_sha: sha, run_number: 7, status, created_at: start, updated_at: end };
}

const TASKS = {
  workflow_runs: [
    task(1, "Typecheck", "#58", HEAD, "success", "2026-12-08T14:02:00Z", "2026-12-08T14:04:00Z"),
    task(2, "Tests (1/3)", "#58", HEAD, "success", "2026-12-08T14:02:00Z", "2026-12-08T14:09:00Z"),
    task(3, "Security scan", "#58", HEAD, "failure", "2026-12-08T14:02:00Z", "2026-12-08T14:03:00Z"),
    task(4, "Typecheck", "#58", "d".repeat(40), "success", "2026-12-08T13:00:00Z", "2026-12-08T13:02:00Z"),
    task(5, "Typecheck", "main", MERGE, "success", "2026-12-08T14:31:00Z", "2026-12-08T14:33:00Z"),
    task(6, "Production build", "main", MERGE, "running", "2026-12-08T14:31:00Z", "2026-12-08T14:40:00Z"),
  ],
};

describe("Forgejo polling", () => {
  it("turns pull requests into branch, PR and merge, and skips old ones", () => {
    const { drafts, pulls } = draftsFromPulls(PULLS, "2026-12-08T15:00:00.000Z", NOW);
    assert.deepEqual(drafts.map((row) => row.stage), ["intake", "forgejo-pr", "merge"]);
    assert.equal(drafts[1]?.prNumber, 58);
    assert.equal(drafts[1]?.occurredAt, "2026-12-08T14:00:00.000Z");
    assert.equal(drafts[2]?.sha, MERGE);
    assert.equal(drafts[2]?.branch, "sbot/fix-thing");
    assert.equal(pulls.length, 1);
  });

  it("maps task words and keeps only the current head of a pull request", () => {
    assert.equal(taskStatus("success"), "passed");
    assert.equal(taskStatus("failure"), "failed");
    assert.equal(taskStatus("running"), "running");
    assert.equal(taskStatus("waiting"), "waiting");
    assert.equal(taskStatus("skipped"), "not-reported");
    const { pulls } = draftsFromPulls(PULLS, "2026-12-08T15:00:00.000Z", NOW);
    const drafts = draftsFromTasks(TASKS, pulls, "2026-12-08T15:00:00.000Z", NOW);
    assert.equal(drafts.some((row) => row.id.startsWith("task:4:")), false);
    const tests = drafts.find((row) => row.stage === "ci-tests-1");
    assert.equal(tests?.branch, "sbot/fix-thing");
    assert.equal(tests?.prNumber, 58);
    assert.equal(tests?.finishedAt, "2026-12-08T14:09:00.000Z");
    const build = drafts.find((row) => row.stage === "ci-build");
    assert.equal(build?.branch, "");
    assert.equal(build?.status, "running");
    assert.equal(build?.finishedAt, null);
  });

  it("shows one change in order with every stage and a per-change median", () => {
    const { drafts: prDrafts, pulls } = draftsFromPulls(PULLS, "2026-12-08T15:00:00.000Z", NOW);
    const drafts: LiveDraft[] = [
      ...prDrafts,
      ...draftsFromTasks(TASKS, pulls, "2026-12-08T15:00:00.000Z", NOW),
    ];
    const deb = draftFromDeployBuild({ deployId: "1", sha: MERGE, buildTime: "2026-12-08T14:45:00Z" });
    assert.ok(deb);
    drafts.push(deb);
    const board = buildLiveBoard({ drafts, dumps: [], now: new Date(NOW).toISOString(), pollConfigured: true });
    assert.equal(board.pollConfigured, true);
    const change = board.changes.find((row) => row.branch === "sbot/fix-thing");
    assert.ok(change);
    assert.deepEqual(change.stages.map((row) => row.id), LIVE_STAGES.map((row) => row.id));
    const by = (id: string) => change.stages.find((row) => row.id === id);
    assert.equal(by("forgejo-pr")?.status, "passed");
    assert.equal(by("ci-typecheck")?.status, "passed");
    assert.equal(by("ci-security")?.status, "failed");
    assert.equal(by("merge")?.status, "passed");
    assert.equal(by("deb")?.status, "passed");
    // The post-merge main run repeats Typecheck. The pull request run is the one that counts.
    assert.equal(by("ci-typecheck")?.at, "2026-12-08T14:02:00.000Z");
    assert.equal(board.counters.medianCiLabel, "7 m 0 s");
  });
});
