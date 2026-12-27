import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterTimeJobs, readTimeJobView, timeJobViewKey, type TimeJobRow } from "./time-job-list.ts";

const jobs: TimeJobRow[] = [
  { key: "field:2", id: 2, number: "000002-2026", name: "Sable warehouse", client: "North", status: "active" },
  { key: "field:1", id: 1, number: "000001-2026", name: "Cedar clinic", client: "Harbor", status: "estimate" },
  { key: "field:3", id: 3, number: "000010-2026", name: "Ivy court", client: "North", status: "active" },
];

describe("week job list", () => {
  it("searches, sorts, and filters without dropping the remembered shape", () => {
    assert.equal(timeJobViewKey("ada"), "crok.time.jobs.v1:ada");
    assert.deepEqual(readTimeJobView('{"sort":"recent","status":"active","customer":"North","query":"ivy"}'), {
      query: "ivy",
      sort: "recent",
      status: "active",
      customer: "North",
    });
    assert.equal(readTimeJobView("nope").sort, "number");
    const found = filterTimeJobs(jobs, { query: "court", sort: "number", status: "", customer: "" });
    assert.deepEqual(found.map((row) => row.number), ["000010-2026"]);
    const north = filterTimeJobs(jobs, { query: "", sort: "name", status: "active", customer: "North" });
    assert.deepEqual(north.map((row) => row.name), ["Ivy court", "Sable warehouse"]);
    const recent = filterTimeJobs(jobs, { query: "", sort: "recent", status: "", customer: "" }, { "field:2": 20, "field:3": 5 });
    assert.equal(recent[0]?.key, "field:2");
    assert.equal(recent.at(-1)?.key, "field:1");
  });
});