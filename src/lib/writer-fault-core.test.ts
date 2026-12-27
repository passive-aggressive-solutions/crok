import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canSeeIngestFault, logWriterFault, resetWriterFaultLog, writerFaultMessage } from "./writer-fault-core.ts";

describe("writer fault log", () => {
  it("keeps a postgres code and collapses whitespace", () => {
    const msg = writerFaultMessage({ code: "42703", message: "column \"mem_used_mb\"\n  does not exist" });
    assert.equal(msg, '42703 column "mem_used_mb" does not exist');
  });

  it("logs each kind at most once a minute", () => {
    resetWriterFaultLog();
    const lines: string[] = [];
    const write = (line: string) => lines.push(line);
    const t = 1_700_000_000_000;
    assert.equal(logWriterFault("ingest_samples", new Error("column missing"), t, write), true);
    assert.equal(logWriterFault("ingest_samples", new Error("column missing"), t + 1_000, write), false);
    assert.equal(logWriterFault("telemetry", new Error("other"), t + 1_000, write), true);
    assert.equal(logWriterFault("ingest_samples", new Error("column missing"), t + 60_000, write), true);
    assert.deepEqual(lines, [
      "[ingest] ingest_samples: column missing",
      "[ingest] telemetry: other",
      "[ingest] ingest_samples: column missing",
    ]);
  });
});

describe("who can see the last ingest error", () => {
  const base = { isOwner: false, isDeveloper: false, role: "estimator" };
  it("owner, it admin and developer", () => {
    assert.equal(canSeeIngestFault({ ...base, isOwner: true }), true);
    assert.equal(canSeeIngestFault({ ...base, isDeveloper: true }), true);
    assert.equal(canSeeIngestFault({ ...base, role: "it_admin" }), true);
    assert.equal(canSeeIngestFault({ ...base, role: "owner" }), true);
    assert.equal(canSeeIngestFault({ ...base, role: "developer" }), true);
  });
  it("hides the database text from the admin role and everyone else", () => {
    assert.equal(canSeeIngestFault(base), false);
    assert.equal(canSeeIngestFault({ ...base, role: "admin" }), false);
    assert.equal(canSeeIngestFault({ ...base, role: "viewer" }), false);
    assert.equal(canSeeIngestFault({ ...base, role: "it" }), false);
  });
});
