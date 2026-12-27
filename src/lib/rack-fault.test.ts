/**
 * EdgeKit is a monitored host. Oct 15: the DevKit was powered off during a UPS move,
 * the heartbeat went stale, and Diagnostics stayed green because EdgeKit was left
 * out of the rack fault set.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { rackFaultDetail, edgekitHostStatus, type HostPulse, type RackFaultReport } from "./rack-fault.ts";

function host(id: string, ok: boolean, ip = ["192", "168", "15", "30"].join(".")) {
  return { id, name: id, ip, ok, ms: ok ? 0.4 : null };
}

function report(hosts: ReturnType<typeof host>[], ageSec: number | null = 10): RackFaultReport {
  return { hosts, ageSec };
}

const freshEdgeKit: HostPulse = { id: "edgekit", ageSec: 4 };

describe("rackFaultDetail", () => {
  it("EdgeKit ICMP down is a fault, and a fresh heartbeat does not clear it", () => {
    const detail = rackFaultDetail(
      report([
        host("node1", true, ["192", "168", "15", "30"].join(".")),
        host("edgekit", false, ["192", "168", "15", "82"].join(".")),
        host("estimate", false, ["192", "168", "15", "122"].join(".")),
      ]),
      [freshEdgeKit],
    );
    assert.equal(detail.fault, true);
    assert.equal(detail.reason, "EdgeKit");
  });

  it("EdgeKit ICMP up with a stale heartbeat is a fault", () => {
    const detail = rackFaultDetail(
      report([
        host("node1", true, ["192", "168", "15", "30"].join(".")),
        host("edgekit", true, ["192", "168", "15", "82"].join(".")),
      ]),
      [{ id: "edgekit", ageSec: 150 }],
    );
    assert.equal(detail.fault, true);
    assert.equal(detail.reason, "EdgeKit");
  });

  it("EdgeKit ICMP up with no heartbeat posted is a fault", () => {
    const detail = rackFaultDetail(
      report([host("node1", true, ["192", "168", "15", "30"].join(".")), host("edgekit", true, ["192", "168", "15", "82"].join("."))]),
      [{ id: "edgekit", ageSec: null }],
    );
    assert.equal(detail.fault, true);
    assert.equal(detail.reason, "EdgeKit");
  });

  it("a heartbeat at 149s is still live", () => {
    const detail = rackFaultDetail(
      report([host("node1", true, ["192", "168", "15", "30"].join(".")), host("edgekit", true, ["192", "168", "15", "82"].join("."))]),
      [{ id: "edgekit", ageSec: 149 }],
    );
    assert.deepEqual(detail, { fault: false, reason: "" });
  });

  it("estimate stays out of the fault set", () => {
    const quiet = rackFaultDetail(
      report([
        host("node1", true, ["192", "168", "15", "30"].join(".")),
        host("node2", true, ["192", "168", "15", "28"].join(".")),
        host("edgekit", true, ["192", "168", "15", "82"].join(".")),
        host("estimate", false, ["192", "168", "15", "122"].join(".")),
      ]),
      [freshEdgeKit],
    );
    assert.deepEqual(quiet, { fault: false, reason: "" });

    const crowded = rackFaultDetail(
      report([
        host("node1", false, ["192", "168", "15", "30"].join(".")),
        host("node2", false, ["192", "168", "15", "28"].join(".")),
        host("qdevice", false, ["192", "168", "15", "29"].join(".")),
        host("edgekit", false, ["192", "168", "15", "82"].join(".")),
        host("estimate", false, ["192", "168", "15", "122"].join(".")),
      ]),
      [freshEdgeKit],
    );
    assert.equal(crowded.fault, true);
    // The retired QDevice is ignored now, so only EdgeKit is added.
    assert.equal(crowded.reason, "Atlanta, Nashville +1");
    assert.equal(crowded.reason.includes("Estimate"), false);
  });

  it("a stale watcher is still a fault on its own", () => {
    const detail = rackFaultDetail(report([host("node1", true), host("edgekit", true, ["192", "168", "15", "82"].join("."))], 91));
    assert.equal(detail.fault, true);
    assert.equal(detail.reason, "Rack watcher");
  });
});

describe("edgekitHostStatus", () => {
  const pingUp = { ok: true, ms: 0.42 };
  const pingDown = { ok: false, ms: null };

  it("ICMP down turns the Diagnostics row red", () => {
    assert.deepEqual(edgekitHostStatus({ watcherFresh: true, ping: pingDown, pulseAgeSec: 4 }), {
      ok: false,
      detail: "no reply",
    });
  });

  it("ICMP up with a stale heartbeat turns the row red", () => {
    assert.deepEqual(edgekitHostStatus({ watcherFresh: true, ping: pingUp, pulseAgeSec: 150 }), {
      ok: false,
      detail: "heartbeat 150s",
    });
    assert.deepEqual(edgekitHostStatus({ watcherFresh: true, ping: pingUp, pulseAgeSec: null }), {
      ok: false,
      detail: "no heartbeat",
    });
  });

  it("ICMP up with a live heartbeat stays green", () => {
    assert.deepEqual(edgekitHostStatus({ watcherFresh: true, ping: pingUp, pulseAgeSec: 149 }), {
      ok: true,
      detail: "0.42 ms",
    });
  });
});

describe("desk copy", () => {
  it("the system map describes Modalix as monitored", () => {
    const src = readFileSync(new URL("./system-map.ts", import.meta.url), "utf8");
    assert.equal(src.includes("Standby for testing"), false);
    assert.equal(src.includes("Not in the receipt scan"), false);
    assert.match(src, /Monitored DevKit/);
    assert.match(src, /Sentinel heartbeat 150 seconds or older/);
  });
});
