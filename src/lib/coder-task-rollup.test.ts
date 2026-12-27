import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countCoderTasks,
  countRollupRows,
  filterCoderTasks,
  isRolledUpCoderStatus,
  rollupCountLabel,
  rollupFailedCoderTasks,
} from "./coder-task-rollup.ts";

type Job = {
  id: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
  task: string;
};

function job(id: string, status: string, minute: number): Job {
  const stamp = new Date(Date.UTC(2026, 11, 20, 12, minute)).toISOString();
  return { id, status, createdAt: stamp, finishedAt: stamp, task: `task ${id}` };
}

/** Newest first, like the desk history. */
const history: Job[] = [
  job("a", "succeeded", 50),
  job("b", "failed", 49),
  job("c", "succeeded", 48),
  job("d", "failed", 47),
  job("e", "cancelled", 46),
  job("f", "failed", 45),
  job("g", "succeeded", 44),
  job("h", "cancelled", 43),
];

describe("coder task rollup", () => {
  it("treats failed and cancelled as rolled-up statuses only", () => {
    assert.equal(isRolledUpCoderStatus("failed"), true);
    assert.equal(isRolledUpCoderStatus("cancelled"), true);
    assert.equal(isRolledUpCoderStatus("succeeded"), false);
    assert.equal(isRolledUpCoderStatus("queued"), false);
    assert.equal(isRolledUpCoderStatus("running"), false);
    assert.equal(isRolledUpCoderStatus("canceled"), false);
  });

  it("rolls up single and consecutive failed/cancelled jobs on All", () => {
    const rows = rollupFailedCoderTasks(history, "all");
    assert.deepEqual(
      rows.map((row) =>
        row.kind === "rollup" ? `rollup:${row.jobs.map((j) => j.id).join("")}` : row.job.id,
      ),
      ["a", "rollup:b", "c", "rollup:def", "g", "rollup:h"],
    );
    const group = rows[3];
    assert.equal(group.kind, "rollup");
    if (group.kind !== "rollup") return;
    assert.equal(group.key, "d");
    assert.equal(group.failed, 2);
    assert.equal(group.cancelled, 1);
    assert.equal(group.newestAt, history[3].finishedAt);
    assert.equal(group.oldestAt, history[5].finishedAt);
    assert.equal(countRollupRows(rows), 3);
  });

  it("keeps every job, in order, across the rows", () => {
    const rows = rollupFailedCoderTasks(history, "all");
    const ids = rows.flatMap((row) =>
      row.kind === "rollup" ? row.jobs.map((j) => j.id) : [row.job.id],
    );
    assert.deepEqual(
      ids,
      history.map((j) => j.id),
    );
  });

  it("does not mutate the input", () => {
    const copy = structuredClone(history);
    rollupFailedCoderTasks(history, "all");
    rollupFailedCoderTasks(history, "failed");
    filterCoderTasks(history, "passed");
    assert.deepEqual(history, copy);
  });

  it("keeps queued and running jobs visible and ungrouped", () => {
    const rows = rollupFailedCoderTasks(
      [
        job("q", "queued", 5),
        job("r", "running", 4),
        job("x", "failed", 3),
        job("y", "running", 2),
      ],
      "all",
    );
    assert.deepEqual(
      rows.map((row) => (row.kind === "rollup" ? "rollup" : row.job.id)),
      ["q", "r", "rollup", "y"],
    );
  });

  it("rolls up a run that reaches the start or end of the list", () => {
    const rows = rollupFailedCoderTasks(
      [job("f1", "failed", 3), job("p", "succeeded", 2), job("c1", "cancelled", 1)],
      "all",
    );
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["rollup", "job", "rollup"],
    );
  });

  it("shows only passed jobs on Passed", () => {
    const rows = rollupFailedCoderTasks(history, "passed");
    assert.deepEqual(
      rows.map((row) => (row.kind === "job" ? row.job.id : "rollup")),
      ["a", "c", "g"],
    );
  });

  it("shows failed and cancelled jobs expanded on Failed", () => {
    const rows = rollupFailedCoderTasks(history, "failed");
    assert.ok(rows.every((row) => row.kind === "job"));
    assert.deepEqual(
      rows.map((row) => (row.kind === "job" ? row.job.id : "")),
      ["b", "d", "e", "f", "h"],
    );
  });

  it("counts pills with cancelled included in Failed", () => {
    assert.deepEqual(countCoderTasks(history), { all: 8, passed: 3, failed: 5 });
    assert.deepEqual(countCoderTasks([]), { all: 0, passed: 0, failed: 0 });
  });

  it("labels counts", () => {
    assert.equal(rollupCountLabel({ failed: 1, cancelled: 0 }), "1 failed");
    assert.equal(rollupCountLabel({ failed: 0, cancelled: 1 }), "1 cancelled");
    assert.equal(rollupCountLabel({ failed: 3, cancelled: 1 }), "3 failed · 1 cancelled");
    assert.equal(rollupCountLabel({ failed: 0, cancelled: 2 }), "2 cancelled");
  });

  it("falls back to created time when a job has no finished time", () => {
    const a = { ...job("a", "failed", 9), finishedAt: null };
    const b = job("b", "failed", 8);
    const rows = rollupFailedCoderTasks([a, b], "all");
    assert.equal(rows[0].kind, "rollup");
    if (rows[0].kind !== "rollup") return;
    assert.equal(rows[0].newestAt, a.createdAt);
    assert.equal(rows[0].oldestAt, b.finishedAt);
  });

  it("handles an empty history", () => {
    assert.deepEqual(rollupFailedCoderTasks([], "all"), []);
    assert.equal(countRollupRows([]), 0);
  });
});
