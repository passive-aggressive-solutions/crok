import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatLocalTime } from "./clock-time.ts";
import { officeFetchIsOpaque, officeHttpStatus, officeReachDetail } from "./office-reach.ts";

const host = readFileSync(join(import.meta.dirname, "../components/office-host.tsx"), "utf8");

describe("office signer error copy", () => {
  it("shows the HTTP status and does not blame the origin allowlist", () => {
    assert.equal(officeHttpStatus("session 502"), 502);
    assert.equal(officeHttpStatus("office 503"), 503);
    assert.equal(officeHttpStatus("status 504"), 504);
    assert.equal(officeHttpStatus("Failed to fetch"), null);
    const line = officeReachDetail("session 502", "Spreadsheet");
    assert.equal(line, "Spreadsheet could not open. Office signer returned 502.");
    assert.match(line!, /Office signer returned 502/);
    assert.doesNotMatch(line!, /allowed|CORS|origin|821/i);
    assert.equal(officeReachDetail("office 503", "Document"), "Document could not open. Office signer returned 503.");
    assert.equal(officeReachDetail("status 401", "PDF"), "PDF could not open. Office signer returned 401.");
  });

  it("mentions origin or CORS only for an opaque browser failure", () => {
    for (const message of [
      "TypeError: Failed to fetch",
      "NetworkError when attempting to fetch resource",
      "Load failed",
      "blocked by CORS policy",
    ]) {
      assert.equal(officeFetchIsOpaque(message), true, message);
      const line = officeReachDetail(message, "Spreadsheet");
      assert.match(line!, /origin or CORS/, message);
      assert.doesNotMatch(line!, /Office signer returned/, message);
      assert.doesNotMatch(line!, /must be allowed/, message);
    }
    assert.equal(officeReachDetail("session ticket unavailable", "Spreadsheet"), null);
    assert.equal(officeReachDetail("editor slot missing", "Spreadsheet"), null);
  });

  it("a status wins over an opaque phrase in the same message", () => {
    const line = officeReachDetail("Failed to fetch session 502", "Slides");
    assert.equal(line, "Slides could not open. Office signer returned 502.");
    assert.doesNotMatch(line!, /CORS/);
  });

  it("appends device-local time and drops a clock string that says UTC", () => {
    const when = formatLocalTime(new Date("2026-10-29T19:42:00Z"));
    assert.doesNotMatch(when, /UTC/);
    const line = officeReachDetail("session 502", "Spreadsheet", when);
    assert.match(line!, new RegExp(`Office signer returned 502 at ${when.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.doesNotMatch(line!, /UTC/);
    const dropped = officeReachDetail("session 502", "Spreadsheet", "7:42 PM UTC");
    assert.equal(dropped, "Spreadsheet could not open. Office signer returned 502.");
    assert.doesNotMatch(dropped!, /UTC/);
    const opaque = officeReachDetail("Failed to fetch", "Document", "7:42 PM");
    assert.match(opaque!, /\(origin or CORS\) at 7:42 PM\./);
    assert.doesNotMatch(opaque!, /UTC/);
  });

  it("the office host uses that copy and the device clock", () => {
    assert.match(host, /officeReachDetail/);
    assert.match(host, /formatLocalTime/);
    assert.match(host, /from "@\/lib\/clock-time"/);
    assert.doesNotMatch(host, /must be allowed/);
    assert.doesNotMatch(host, /timeZone/);
    assert.doesNotMatch(host, /UTC/);
  });
});
