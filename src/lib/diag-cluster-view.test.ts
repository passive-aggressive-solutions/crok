import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseClusterStatus, parseResources } from "./diag-pve-core.ts";
import { buildClusterView } from "./diag-cluster-view.ts";

// Shapes copied from pvesh get /cluster/status and /cluster/resources on node1, 2026-12-07.
const statusBody = {
  data: [
    { type: "cluster", name: "example-cluster", nodes: 3, quorate: 1 },
    { type: "node", name: "node3", nodeid: 3, ip: ["192", "168", "15", "52"].join("."), online: 1, local: 0 },
    { type: "node", name: "node2", nodeid: 2, ip: ["192", "168", "15", "28"].join("."), online: 1, local: 0 },
    { type: "node", name: "node1", nodeid: 1, ip: ["192", "168", "15", "30"].join("."), online: 1, local: 1 },
  ],
};
const resourcesBody = {
  data: [
    { type: "node", node: "node1", status: "online", cpu: 0.011, maxcpu: 72, mem: 67.1 * 1024 ** 3, maxmem: 502.5 * 1024 ** 3, uptime: 370800 },
    { type: "node", node: "node2", status: "online", cpu: 0.007, maxcpu: 72, mem: 49.5 * 1024 ** 3, maxmem: 125.5 * 1024 ** 3, uptime: 14400 },
    { type: "node", node: "node3", status: "online", cpu: 0.002, maxcpu: 12, mem: 5.6 * 1024 ** 3, maxmem: 31.1 * 1024 ** 3, uptime: 630000 },
    { type: "storage", node: "node2", storage: "knox" },
    { type: "lxc", node: "node1", vmid: 871, name: "crok-app", status: "running", cpu: 0.009, maxcpu: 4, mem: 0.4 * 1024 ** 3, maxmem: 15.8 * 1024 ** 3, disk: 12 * 1024 ** 3, maxdisk: 32 * 1024 ** 3, uptime: 370800 },
    { type: "qemu", node: "node2", vmid: 910, name: "rockwell-dev", status: "stopped", cpu: 0, maxcpu: 12, mem: 0, maxmem: 32 * 1024 ** 3, disk: 0, maxdisk: 250 * 1024 ** 3, uptime: 0 },
    { type: "lxc", node: "node2", vmid: 805, name: "account", status: "running", cpu: 0.001, maxcpu: 2, mem: 0.3 * 1024 ** 3, maxmem: 4 * 1024 ** 3, disk: 3 * 1024 ** 3, maxdisk: 20 * 1024 ** 3, uptime: 14000 },
  ],
};

// The rack watcher on the rack watcher container still pings the retired QDevice, which does not answer.
const pings = [
  { id: "node1", name: "Atlanta", ip: ["192", "168", "15", "30"].join("."), ms: 0.04, ok: true },
  { id: "node2", name: "Nashville", ip: ["192", "168", "15", "28"].join("."), ms: 0.36, ok: true },
  { id: "qdevice", name: "QDevice", ip: ["192", "168", "15", "29"].join("."), ms: null, ok: false },
];

describe("Diagnostics cluster view", () => {
  it("reads quorum and membership from Proxmox, with node3 as the third vote", () => {
    const status = parseClusterStatus(statusBody)!;
    assert.equal(status.quorate, true);
    const res = parseResources(resourcesBody);
    const view = buildClusterView({
      pve: { ok: true, status, nodes: res.nodes, guests: res.guests, readAt: "x" },
      pings,
      pingFresh: true,
      appHostname: "crok-app",
    });
    assert.equal(view.quorum.votes, 3);
    assert.equal(view.quorum.expected, 3);
    assert.equal(view.quorum.quorate, true);
    assert.equal(view.quorum.voters, "Atlanta · Nashville · Busy Ranch");
    assert.deepEqual(view.nodes.map((n) => n.id), ["node1", "node2", "node3"]);
    assert.ok(view.nodes.every((n) => n.status === "online"));
    assert.equal(Math.round(view.nodes[1]!.memTotalGb!), 126);
  });

  it("lists real guests with live usage and marks this app server", () => {
    const status = parseClusterStatus(statusBody)!;
    const res = parseResources(resourcesBody);
    const view = buildClusterView({
      pve: { ok: true, status, nodes: res.nodes, guests: res.guests, readAt: "x" },
      pings,
      pingFresh: true,
      appHostname: "crok-app",
    });
    assert.deepEqual(view.guests.map((g) => g.vmid), [871, 805, 910]);
    const app = view.guests.find((g) => g.vmid === 871)!;
    assert.equal(app.thisGuest, true);
    assert.equal(app.cpuPct!.toFixed(1), "0.9");
    const vm = view.guests.find((g) => g.vmid === 910)!;
    assert.equal(vm.kind, "qemu");
    assert.equal(vm.status, "stopped");
    assert.equal(vm.cpuPct, null);
  });

  it("without Proxmox, the retired QDevice ping is not a vote and node3 is unknown, not offline", () => {
    const view = buildClusterView({
      pve: { ok: false, reason: "unreachable" },
      pings,
      pingFresh: true,
      appHostname: "crok-app",
    });
    assert.deepEqual(view.nodes.map((n) => [n.id, n.status]), [
      ["node1", "online"],
      ["node2", "online"],
      ["node3", "unknown"],
    ]);
    assert.equal(view.quorum.confirmed, false);
    assert.equal(view.guests.length, 0);
  });

  it("the cluster catalog has no QDevice and no placeholder guests", () => {
    for (const f of ["src/lib/cluster.ts", "src/lib/infrastructure.ts", "src/components/infrastructure-diagnostics.tsx", "src/lib/system-map.ts"]) {
      const src = readFileSync(join(import.meta.dirname, "../..", f), "utf8");
      assert.doesNotMatch(src, /QDevice|192\.0\.2\.29|Leftover restore/, f);
    }
  });
});
