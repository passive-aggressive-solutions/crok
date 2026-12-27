import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  COMPANY_MS,
  LONG_MS,
  requestBudget,
  requestCapLog,
  requestCapMessage,
  requestTimeoutMs,
  responseCappedAsJson,
  responseMaxBytes,
  SCAN_CAP_MS,
  SCAN_FLOOR_MS,
  scanDeadlineMs,
  serverFnDevId,
  serverFnProdId,
  WORKBOOK_MS,
} from "./request-cap-core.ts";

function fnPath(file: string, fn: string, kind: "prod" | "dev"): string {
  const id = kind === "prod" ? serverFnProdId(file, fn) : serverFnDevId(file, fn);
  return `/_serverFn/${id}`;
}

describe("request caps", () => {
  it("uses the defaults and the env overrides", () => {
    assert.equal(requestTimeoutMs({}), 30_000);
    assert.equal(requestTimeoutMs({ CROK_REQUEST_TIMEOUT_MS: "5000" }), 5000);
    assert.equal(requestTimeoutMs({ CROK_REQUEST_TIMEOUT_MS: "nope" }), 30_000);
    assert.equal(responseMaxBytes({}), 8 * 1024 * 1024);
    assert.equal(responseMaxBytes({ CROK_RESPONSE_MAX_BYTES: "2048" }), 2048);
  });

  it("names a Ref and logs the budget", () => {
    assert.match(requestCapMessage("ab12cd34", "size"), /too large/);
    assert.match(requestCapMessage("ab12cd34", "time"), /too long/);
    assert.match(requestCapLog({ ref: "ab12cd34", route: "/api/estimating", ms: 12, bytes: 40, outcome: "ok", budget: "default" }), /route=\/api\/estimating ms=12 bytes=40 outcome=ok budget=default/);
  });

  it("keeps the virus-scan deadline", () => {
    assert.equal(scanDeadlineMs(0), SCAN_FLOOR_MS);
    assert.equal(scanDeadlineMs(55 * 1024 * 1024), SCAN_FLOOR_MS);
    assert.equal(scanDeadlineMs(100 * 1024 * 1024), 100 * 5_000);
    assert.equal(scanDeadlineMs(2 * 1024 * 1024 * 1024), SCAN_CAP_MS);
  });

  it("does not cap a workbook upload or commit at 30 seconds", () => {
    const file = "src/lib/estimating-workbook.ts";
    for (const kind of ["prod", "dev"] as const) {
      const stage = requestBudget(fnPath(file, "finishEstimatingUpload", kind));
      const commit = requestBudget(fnPath(file, "commitEstimatingImport", kind));
      assert.equal(stage.name, "workbook");
      assert.equal(commit.name, "workbook");
      assert.ok(stage.ms >= WORKBOOK_MS && stage.ms > 30_000);
      assert.ok(commit.ms >= WORKBOOK_MS && commit.ms > 30_000);
    }
    const chunk = requestBudget(fnPath(file, "putEstimatingChunk", "prod"), 55 * 1024 * 1024);
    assert.equal(chunk.name, "scan");
    assert.equal(chunk.ms, SCAN_FLOOR_MS);
    assert.ok(chunk.ms > 30_000);
  });

  it("does not cap a company export at 30 seconds", () => {
    const file = "src/lib/company-archive.ts";
    for (const kind of ["prod", "dev"] as const) {
      const budget = requestBudget(fnPath(file, "exportCompany", kind));
      assert.equal(budget.name, "company");
      assert.equal(budget.ms, COMPANY_MS);
      assert.ok(budget.ms > 30_000);
    }
    const route = requestBudget("/api/company-export");
    assert.equal(route.name, "company");
    assert.equal(route.ms, COMPANY_MS);
    const restore = requestBudget(fnPath(file, "restoreCompanyExport", "prod"));
    assert.equal(restore.ms, COMPANY_MS);
  });

  it("leaves an ordinary request and the backup marker on the 30 second clock", () => {
    assert.equal(requestBudget("/api/health").ms, 30_000);
    assert.equal(requestBudget(fnPath("src/lib/helper-backup.ts", "requestHelperBackup", "prod")).name, "default");
    assert.equal(requestBudget("/_serverFn/not-a-real-id").ms, 30_000);
    assert.equal(requestBudget("/api/ai-chat-stream").ms, LONG_MS);
    assert.equal(requestBudget("/print/000001-2026").name, "print");
  });

  it("measures JSON and leaves streams and binary alone", () => {
    assert.equal(responseCappedAsJson("application/json; charset=utf-8"), true);
    assert.equal(responseCappedAsJson("application/problem+json"), true);
    assert.equal(responseCappedAsJson("application/x-ndjson; charset=utf-8"), false);
    assert.equal(responseCappedAsJson("text/event-stream"), false);
    assert.equal(responseCappedAsJson("application/x-tss-framed; v=1"), false);
    assert.equal(responseCappedAsJson("application/octet-stream"), false);
    assert.equal(responseCappedAsJson("text/html"), false);
    assert.equal(responseCappedAsJson(null), false);
  });
});
