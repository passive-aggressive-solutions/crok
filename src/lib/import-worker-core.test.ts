import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  WORKER_QUEUES,
  importWorkerRequested,
  workerPulseFresh,
  workbookCommitRoute,
} from "./import-worker-core.ts";

describe("workbook commit route", () => {
  it("stays in the web process unless a worker pulse is fresh", () => {
    assert.equal(importWorkerRequested(undefined), false);
    assert.equal(importWorkerRequested("off"), false);
    assert.equal(importWorkerRequested("1"), true);
    const now = Date.parse("2026-11-11T12:00:00Z");
    assert.equal(workerPulseFresh(null, now), false);
    assert.equal(workerPulseFresh("2026-11-11T11:59:50Z", now), true);
    assert.equal(workerPulseFresh("2026-11-11T11:59:00Z", now), false);
    assert.equal(workbookCommitRoute(false, true), "process");
    assert.equal(workbookCommitRoute(true, false), "process");
    assert.equal(workbookCommitRoute(true, true), "worker");
    assert.equal(WORKER_QUEUES.workbookCommit, "workbook-commit");
    assert.equal(typeof WORKER_QUEUES.proposalPdf, "string");
    const web = readFileSync(join(import.meta.dirname, "estimating-workbook.ts"), "utf8");
    const step = web.indexOf("assertMajorGrantReady(");
    const route = web.indexOf("importWorkerRequested(");
    const direct = web.indexOf("commitMajorStep(");
    assert.ok(step > 0 && route > step && direct > route);
    const unit = readFileSync(join(import.meta.dirname, "..", "..", "ops", "crok-worker.service"), "utf8");
    assert.match(unit, /MemoryMax=2G/);
    assert.match(unit, /CPUQuota=100%/);
    assert.match(unit, /Restart=always/);
    assert.match(unit, /EnvironmentFile=/);
    assert.doesNotMatch(unit, /DATABASE_URL=/);
  });
});
