import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_SNAPSHOT_POLICY, POLICY_MAX, REPLICA_PARENTS, TENANT_REPLICA_ROOT, TENANT_ROOTS, VOLUME_PARENTS, agentSnapshotKeeps, canEditSnapshotRetention, isItAdminRole, checkTenantRequest, checkTenantRoom, hostedTenant, parseTenantResult, replicaParent, tenantParentFor, allParentLabels, parentFor, checkJobRequest, checkMoveJob, checkReplicateJob, checkRestoreJob, checkSnapshotJob, datasetAllowed, manualSnapshotName, shownSnapshotPolicy,
  moveTarget, parseAgentResult, parsePrunedReport, parseReplicationReport, parseSnapshotReport, replicaTarget, replicateSnapshotName, replicationDue, restoreTarget, validatePolicy, volumeStatusAfter,
} from "./storage-volume-jobs-core.ts";
import {
  isFilesDataset, mountAction, mountFailedSentence, mountFailureMessage, mountReportIsNew, mountRequestSentence, mountedSentence, parseMountReport, parseMountSentence, pendingMounts, unmountedDatasets, unmountedSentence,
  type MountNote,
} from "./storage-volume-mounts-core.ts";

const GB = 1024 ** 3;
const planned = { node: "node2", pool: "knox", dataset: "knox/crok/jobs-files", status: "planned", quotaBytes: 500 * GB, usedBytes: null };

describe("volume jobs: allowed datasets", () => {
  it("only one level under the fixed parent on the pool's node", () => {
    assert.equal(datasetAllowed("node2", "knox", "knox/crok/jobs-files"), true);
    assert.equal(datasetAllowed("node2", "tank", "tank/crok/mail-store"), true);
    assert.equal(datasetAllowed("node1", "tank", "tank/crok/archive"), true);
    assert.equal(datasetAllowed("node1", "rpool", "rpool/crok/archive"), false, "node1 has no rpool");
    for (const [n, p, d] of [
      ["node1", "knox", "knox/crok/jobs-files"],
      ["node2", "knox", "knox/crok"],
      ["node2", "knox", "knox/jobs-files"],
      ["node2", "knox", "knox/crok/a/b"],
      ["node2", "knox", "knox/crok/../x"],
      ["node2", "knox", "tank/crok/jobs-files"],
      ["node2", "knox", "knox/crok/Jobs"],
      ["node2", "evil", "evil/crok/x1"],
    ]) assert.equal(datasetAllowed(n, p, d), false, d);
  });
  it("node1 tank and node2 tank never stand in for each other", () => {
    assert.equal(datasetAllowed("node1", "tank", "tank/crok/db-one"), true);
    assert.equal(datasetAllowed("node2", "tank", "tank/crok/db-one"), true);
    assert.equal(datasetAllowed("node1", "knox", "knox/crok/db-one"), false);
    assert.equal(datasetAllowed("node3", "tank", "tank/crok/db-one"), false);
    assert.equal(datasetAllowed("node1", "toString", "toString/x/abc"), false);
    assert.equal(parentFor("node1", "tank"), "tank/crok");
    assert.equal(parentFor("node1", "rpool"), null);
    assert.deepEqual(allParentLabels(), ["node1:tank/crok", "node2:knox/crok", "node2:tank/crok"]);
  });
  it("parents match the agent script, node by node", () => {
    const py = readFileSync(new URL("../../scripts/crok-volume-agent.py", import.meta.url), "utf8");
    const block = py.match(/^PARENTS = \{\n([\s\S]*?)^\}/m);
    assert.ok(block, "PARENTS block in agent");
    const lines = block[1].trim().split("\n").map((l) => l.trim());
    const want = Object.entries(VOLUME_PARENTS).map(
      ([node, pools]) => `"${node}": {${Object.entries(pools).map(([p, d]) => `"${p}": "${d}"`).join(", ")}},`,
    );
    assert.deepEqual(lines, want);
    assert.doesNotMatch(py, /rpool/);
    const rblock = py.match(/^REPLICA_PARENTS = \{\n([\s\S]*?)^\}/m);
    assert.ok(rblock, "REPLICA_PARENTS block in agent");
    const rlines = rblock[1].trim().split("\n").map((l) => l.trim());
    const rwant = Object.entries(REPLICA_PARENTS).map(([node, d]) => `"${node}": "${d}",`);
    assert.deepEqual(rlines, rwant);
  });
});

describe("volume jobs: requests", () => {
  it("create a planned volume", () => {
    assert.equal(checkJobRequest("create", planned, 50 * GB, false), 50 * GB);
    assert.throws(() => checkJobRequest("create", { ...planned, status: "ready" }, 50 * GB, false));
    assert.throws(() => checkJobRequest("create", planned, 50 * GB, true), /already has a job/);
  });
  it("no destroy, ever", () => {
    assert.throws(() => checkJobRequest("destroy", planned, 50 * GB, false), /Only create and resize/);
  });
  it("quota limits", () => {
    assert.throws(() => checkJobRequest("create", planned, GB / 2, false));
    assert.throws(() => checkJobRequest("create", planned, 2 * 1024 * 1024 * GB, false));
  });
  it("resize: grow freely, shrink only above used + 10%", () => {
    const ready = { ...planned, status: "ready", usedBytes: 100 * GB };
    assert.equal(checkJobRequest("resize", ready, 2048 * GB, false), 2048 * GB);
    assert.equal(checkJobRequest("resize", ready, 111 * GB, false), 111 * GB);
    assert.throws(() => checkJobRequest("resize", ready, 105 * GB, false), /plus 10%/);
    assert.throws(() => checkJobRequest("resize", { ...ready, usedBytes: null }, 100 * GB, false), /measured/);
    assert.throws(() => checkJobRequest("resize", ready, 500 * GB, false), /already/);
    assert.throws(() => checkJobRequest("resize", planned, 600 * GB, false), /ready or adopted/);
  });
  it("adopted volumes outside the parent can't be touched", () => {
    assert.throws(() => checkJobRequest("resize", { ...planned, status: "adopted", dataset: "knox/files-host" }, 600 * GB, false), /only works directly under knox\/crok/);
  });
});

describe("volume jobs: agent results", () => {
  it("parses and clamps", () => {
    const r = parseAgentResult({ id: 3, ok: true, quota: "53687091200", used: "0", avail: "53687091200", message: "done\nok" });
    assert.equal(r.quotaBytes, 50 * GB);
    assert.equal(r.message, "done ok");
    assert.equal(parseAgentResult({ id: 3, ok: false, quota: null }).quotaBytes, null);
    assert.throws(() => parseAgentResult({ id: "x", ok: true }));
    assert.throws(() => parseAgentResult({ id: 1, ok: "yes" }));
    assert.throws(() => parseAgentResult({ id: 1, ok: true, used: "-1" }));
  });
  it("volume status after a job", () => {
    assert.equal(volumeStatusAfter("create", true, "provisioning"), "ready");
    assert.equal(volumeStatusAfter("create", false, "provisioning"), "error");
    assert.equal(volumeStatusAfter("resize", false, "ready"), "ready");
    assert.equal(volumeStatusAfter("create", true, "retired"), "retired");
    assert.equal(volumeStatusAfter("resize", true, "retired"), "retired");
  });
});

describe("volume jobs: phase 4 snapshots and restore", () => {
  const ready = { ...planned, status: "ready", usedBytes: 10 * GB };
  const now = new Date("2026-10-14T15:04:00Z");
  it("snapshot only on a ready CROK volume with no open job", () => {
    assert.doesNotThrow(() => checkSnapshotJob(ready, false));
    assert.throws(() => checkSnapshotJob(planned, false), /ready/);
    assert.throws(() => checkSnapshotJob(ready, true), /already has a job/);
    assert.throws(() => checkSnapshotJob({ ...ready, dataset: "knox/files-host" }, false), /CROK parent/);
    assert.equal(manualSnapshotName(now), "crok-manual-202610141504");
  });
  it("restore needs a known, sane snapshot name", () => {
    assert.doesNotThrow(() => checkRestoreJob(ready, "crok-auto-daily-202610140000", true, false));
    assert.throws(() => checkRestoreJob(ready, "x; rm -rf /", true, false), /looks wrong/);
    assert.throws(() => checkRestoreJob(ready, "crok-manual-1", false, false), /latest report/);
  });
  it("restore target is a new sibling under the same parent", () => {
    const t = restoreTarget("node2", "knox", "knox/crok/jobs-files", now);
    assert.equal(t, "knox/crok/jobs-files-r2610141504");
    assert.equal(datasetAllowed("node2", "knox", t), true);
    const long = restoreTarget("node2", "knox", `knox/crok/${"a".repeat(48)}`, now);
    assert.equal(datasetAllowed("node2", "knox", long), true);
    assert.throws(() => restoreTarget("node2", "knox", "knox/files-host", now));
  });
  it("policy limits", () => {
    assert.deepEqual(validatePolicy(DEFAULT_SNAPSHOT_POLICY), DEFAULT_SNAPSHOT_POLICY);
    assert.deepEqual(validatePolicy({ enabled: true, hourly: 0, daily: 0, monthly: 0 }), { enabled: true, hourly: 0, daily: 0, monthly: 0 });
    assert.deepEqual(validatePolicy({ enabled: true, hourly: POLICY_MAX.hourly, daily: POLICY_MAX.daily, monthly: POLICY_MAX.monthly }), {
      enabled: true,
      hourly: POLICY_MAX.hourly,
      daily: POLICY_MAX.daily,
      monthly: POLICY_MAX.monthly,
    });
    assert.throws(() => validatePolicy({ enabled: true, hourly: -1, daily: 1, monthly: 1 }), /Keep hourly must be a whole number from 0 to 168/);
    assert.throws(() => validatePolicy({ enabled: true, hourly: 1, daily: 1.5, monthly: 1 }));
    assert.throws(() => validatePolicy({ enabled: true, hourly: 169, daily: 1, monthly: 1 }), /168/);
    assert.throws(() => validatePolicy({ enabled: true, hourly: 1, daily: 1, monthly: 99 }));
  });
  it("pruning uses a saved policy, and an unset volume stays off", () => {
    assert.deepEqual(agentSnapshotKeeps(null), { hourly: 0, daily: 0, monthly: 0 });
    assert.deepEqual(agentSnapshotKeeps({ enabled: null, hourly: null, daily: null, monthly: null }), { hourly: 0, daily: 0, monthly: 0 });
    assert.deepEqual(shownSnapshotPolicy(null), { enabled: false, hourly: 24, daily: 14, monthly: 6 });
    assert.deepEqual(shownSnapshotPolicy({ enabled: null, hourly: null, daily: null, monthly: null }), { enabled: false, hourly: 24, daily: 14, monthly: 6 });
    assert.deepEqual(agentSnapshotKeeps({ enabled: true, hourly: 12, daily: 3, monthly: 2 }), { hourly: 12, daily: 3, monthly: 2 });
    assert.deepEqual(agentSnapshotKeeps({ enabled: false, hourly: 12, daily: 3, monthly: 2 }), { hourly: 0, daily: 0, monthly: 0 });
    assert.deepEqual(shownSnapshotPolicy({ enabled: false, hourly: 12, daily: 3, monthly: 2 }), { enabled: false, hourly: 12, daily: 3, monthly: 2 });
    const snaps = readFileSync(new URL("./storage-volume-snapshots.ts", import.meta.url), "utf8");
    assert.match(snaps, /agentSnapshotKeeps\(/);
    assert.match(snaps, /canEditSnapshotRetention\(/);
    assert.match(snaps, /noteChange\(/);
    const saveStart = snaps.indexOf("export const saveSnapshotPolicy");
    const save = snaps.slice(saveStart, snaps.indexOf("export const requestSnapshotJob"));
    assert.match(save, /keep hourly \$\{p\.hourly\}/);
    assert.doesNotMatch(save, /assertStorageAdmin/);
  });
  it("only Owner, Admin, and IT Admin can change snapshot keep counts", () => {
    assert.equal(canEditSnapshotRetention({ isOwner: true, role: "viewer" }), true);
    assert.equal(canEditSnapshotRetention({ role: "owner" }), true);
    assert.equal(canEditSnapshotRetention({ role: "admin" }), true);
    assert.equal(canEditSnapshotRetention({ role: "it_admin" }), true);
    assert.equal(canEditSnapshotRetention({ role: "IT Admin" }), true);
    assert.equal(canEditSnapshotRetention({ role: "it-admin" }), true);
    for (const role of ["it", "developer", "estimator", "chief_estimator", "viewer", ""]) {
      assert.equal(canEditSnapshotRetention({ isOwner: false, role }), false, role);
    }
    assert.equal(isItAdminRole({ role: "it_admin" }), true);
    assert.equal(isItAdminRole({ role: "IT Admin" }), true);
    assert.equal(isItAdminRole({ role: "it-admin" }), true);
    for (const role of ["owner", "admin", "it", "developer", "estimator", ""]) {
      assert.equal(isItAdminRole({ role }), false, role);
    }
  });
  it("parses the snapshot report", () => {
    const r = parseSnapshotReport({ snapshots: [{ dataset: "knox/crok/a1", name: "crok-auto-hourly-202610141500", creation: 1760454000, used: "4096" }] });
    assert.equal(r[0].usedBytes, 4096);
    assert.equal(r[0].createdAt, new Date(1760454000 * 1000).toISOString());
    assert.throws(() => parseSnapshotReport({}));
    assert.throws(() => parseSnapshotReport({ snapshots: [{ dataset: "knox/crok/a1", name: "../x", creation: 1 }] }));
  });
  it("agent script never rolls back, renames or promotes; only auto-snapshot destroy", () => {
    const py = readFileSync(new URL("../../scripts/crok-volume-agent.py", import.meta.url), "utf8");
    for (const bad of ['"rollback"', '"rename"', '"promote"']) assert.ok(!py.includes(bad), bad);
    // The only destroy is one auto snapshot by full name (see storage-usage-core.test.ts).
    assert.equal(py.match(/"destroy"/g)?.length, 1);
    assert.match(py, /\[ZFS, "clone"/);
    assert.match(py, /\[ZFS, "send"/);
    assert.match(py, /\[ZFS, "recv", "-u"/);
  });
});

describe("pruned report", () => {
  it("accepts only automatic snapshot names", () => {
    assert.deepEqual(parsePrunedReport({ snapshots: [] }), []);
    assert.deepEqual(parsePrunedReport({ pruned: [{ dataset: "knox/crok/a1", name: "crok-auto-daily-202610140000" }] }), [{ dataset: "knox/crok/a1", name: "crok-auto-daily-202610140000" }]);
    assert.throws(() => parsePrunedReport({ pruned: [{ dataset: "knox/crok/a1", name: "crok-manual-202610140000" }] }), /automatic/);
    assert.throws(() => parsePrunedReport({ pruned: [{ dataset: "knox/crok/a1", name: "crok-auto-weekly-202610140000" }] }), /automatic/);
    assert.throws(() => parsePrunedReport({ pruned: "x" }));
  });
});

describe("volume jobs: phase 5 replicate and move", () => {
  const ready = { ...planned, status: "ready", usedBytes: 10 * GB };
  const now = new Date("2026-10-14T15:04:00Z");
  it("replicate only from a ready node2 CROK volume", () => {
    assert.doesNotThrow(() => checkReplicateJob(ready, false));
    assert.throws(() => checkReplicateJob(planned, false), /ready/);
    assert.throws(() => checkReplicateJob(ready, true), /already has a job/);
    assert.throws(() => checkReplicateJob({ ...ready, node: "node1", pool: "tank", dataset: "tank/crok/archive" }, false), /Nashville/);
    assert.equal(replicaTarget("knox/crok/jobs-files", "node2", "knox"), "tank/crok-replicas/jobs-files");
    assert.equal(replicateSnapshotName(now), "crok-repl-202610141504");
  });
  it("move target is the same child under another CROK parent", () => {
    assert.equal(moveTarget("node2", "knox", "knox/crok/jobs-files", "node2", "tank"), "tank/crok/jobs-files");
    assert.equal(moveTarget("node2", "knox", "knox/crok/jobs-files", "node1", "tank"), "tank/crok/jobs-files");
    assert.throws(() => moveTarget("node2", "knox", "knox/crok/jobs-files", "node2", "knox"), /different/);
    assert.equal(checkMoveJob(ready, "node2", "tank", false), "tank/crok/jobs-files");
    assert.throws(() => checkMoveJob(ready, "node2", "knox", false), /different/);
    assert.throws(() => checkMoveJob(planned, "node2", "tank", false), /ready/);
  });
  it("replication due after a day or never", () => {
    assert.equal(replicationDue(null, Date.parse("2026-10-14T12:00:00Z")), true);
    assert.equal(replicationDue("2026-10-14T00:00:00.000Z", Date.parse("2026-10-14T12:00:00Z")), false);
    assert.equal(replicationDue("2026-10-13T11:00:00.000Z", Date.parse("2026-10-14T12:00:00Z")), true);
  });
  it("parses the replication report", () => {
    const r = parseReplicationReport({
      replications: [{ dataset: "knox/crok/a1", ok: true, snapshot: "crok-repl-202610141504", message: "ok", used: "1", avail: "2" }],
    });
    assert.equal(r[0].snapshot, "crok-repl-202610141504");
    assert.equal(r[0].usedBytes, 1);
    assert.deepEqual(parseReplicationReport({}), []);
    assert.throws(() => parseReplicationReport({ replications: [{ dataset: "knox/crok/a1", ok: "yes" }] }));
    assert.throws(() => parseReplicationReport({ replications: [{ dataset: "../x", ok: true, snapshot: "", message: "" }] }));
  });
});

describe("phase 7: hosted mode (per-company parent datasets and company quota)", () => {
  it("reads the tenant slug from the site env, strictly", () => {
    assert.equal(hostedTenant({}), null);
    assert.equal(hostedTenant({ CROK_HOSTED_TENANT: "acme-roofing" }), "acme-roofing");
    assert.equal(hostedTenant({ CROK_HOSTED_TENANT: " Acme " }), "acme");
    for (const bad of ["a", "../x", "acme/b", "acme roofing", "-acme", "x".repeat(40)]) assert.equal(hostedTenant({ CROK_HOSTED_TENANT: bad }), null, bad);
  });
  it("hosted volumes live only under <pool>/tenants/<slug>", () => {
    assert.equal(parentFor("node2", "knox", "acme"), "knox/tenants/acme");
    assert.equal(parentFor("node1", "tank", "acme"), "tank/tenants/acme");
    assert.equal(parentFor("node2", "rpool", "acme"), null);
    assert.equal(datasetAllowed("node2", "knox", "knox/tenants/acme/jobs-files"), false, "on-prem default does not know tenants");
    assert.equal(parentFor("node2", "knox", null), "knox/crok");
    assert.equal(tenantParentFor("node2", "knox", "../x"), null);
    assert.deepEqual(allParentLabels("acme"), ["node1:tank/tenants/acme", "node2:knox/tenants/acme", "node2:tank/tenants/acme"]);
    assert.equal(replicaParent("node1", "acme"), "tank/tenant-replicas/acme");
    assert.equal(replicaParent("node1", null), "tank/crok-replicas");
  });
  it("company quota: volumes must fit", () => {
    assert.throws(() => checkTenantRoom(null, 0, GB), /company storage quota/);
    checkTenantRoom(100 * GB, 60 * GB, 40 * GB);
    assert.throws(() => checkTenantRoom(100 * GB, 60 * GB, 41 * GB), /40 GB of 100 GB/);
  });
  it("company quota requests", () => {
    const o = { reserved: 0, usedBytes: null, current: null, hasOpenJob: false };
    assert.deepEqual(checkTenantRequest("acme", "node2", "knox", 500 * GB, o), { node: "node2", pool: "knox", dataset: "knox/tenants/acme", quotaBytes: 500 * GB });
    assert.throws(() => checkTenantRequest(null, "node2", "knox", 500 * GB, o), /hosted/);
    assert.throws(() => checkTenantRequest("acme", "node1", "knox", 500 * GB, o));
    assert.throws(() => checkTenantRequest("acme", "node2", "knox", 500 * GB, { ...o, hasOpenJob: true }));
    assert.throws(() => checkTenantRequest("acme", "node2", "knox", 100 * GB, { ...o, reserved: 200 * GB }), /reserve/);
    assert.throws(() => checkTenantRequest("acme", "node2", "knox", 100 * GB, { ...o, usedBytes: 95 * GB }), /plus 10%/);
    assert.throws(() => checkTenantRequest("acme", "node2", "knox", 100 * GB, { ...o, current: 100 * GB }), /already/);
    assert.throws(() => checkTenantRequest("acme", "node2", "knox", 0.5 * GB, o));
  });
  it("parses the agent's tenant result", () => {
    const r = parseTenantResult({ tenant: { pool: "knox", dataset: "knox/tenants/acme", ok: true, quota: "536870912000", used: "0", avail: "1" } });
    assert.equal(r.quotaBytes, 500 * GB);
    assert.throws(() => parseTenantResult({ tenant: { pool: "knox", dataset: "knox/../x y", ok: true } }));
    assert.throws(() => parseTenantResult({}));
  });
  it("tenant roots match the agent script, and the agent only touches its own <root>/<slug>", () => {
    const py = readFileSync(new URL("../../scripts/crok-volume-agent.py", import.meta.url), "utf8");
    const block = py.match(/^TENANT_ROOTS = \{\n([\s\S]*?)^\}/m);
    assert.ok(block, "TENANT_ROOTS block in agent");
    const lines = block[1].trim().split("\n").map((l) => l.trim());
    const want = Object.entries(TENANT_ROOTS).map(
      ([node, pools]) => `"${node}": {${Object.entries(pools).map(([p, d]) => `"${p}": "${d}"`).join(", ")}},`,
    );
    assert.deepEqual(lines, want);
    assert.match(py, new RegExp(`TENANT_REPLICA_ROOT = "${TENANT_REPLICA_ROOT}"`));
    assert.match(py, /if job\.get\("dataset"\) != f"\{root\}\/\{tenant\}":/);
    const fn = py.slice(py.indexOf("def do_tenant_job"), py.indexOf("def allowed("));
    assert.doesNotMatch(fn, /destroy|rename|rollback|"-r"|"-p"/);
  });
});

describe("volume mounts: host namespace check and doctor", () => {
  const ds = "knox/crok/expense-files";
  it("canmount=on and not mounted needs a mount; anything else does not", () => {
    assert.equal(mountAction("on", "no"), "mount");
    assert.equal(mountAction("on", "yes"), "ok");
    assert.equal(mountAction("off", "no"), "skip");
    assert.equal(mountAction("noauto", "no"), "skip");
    assert.equal(mountAction("", "no"), "skip");
  });
  it("only knox/crok/*-files datasets are doctor targets", () => {
    for (const name of ["knox/crok/estimate-files", "knox/crok/expense-files", "knox/crok/ai-files", "knox/crok/recruit-files", "knox/crok/storage-files", "knox/crok/jobs-files"]) {
      assert.equal(isFilesDataset(name), true, name);
    }
    for (const name of ["knox/crok/estimate", "tank/crok/estimate-files", "knox/crok/a/estimate-files", "knox/crok/-files", "knox/tenants/acme/estimate-files", "knox/crok/estimate-files\n"]) {
      assert.equal(isFilesDataset(name), false, JSON.stringify(name));
    }
  });
  it("a create that is not a host mount fails instead of reporting success", () => {
    const missing = mountFailureMessage(ds, "no", `/knox/crok/expense-files`, false);
    assert.match(missing ?? "", /not mounted on the host/);
    assert.match(missing ?? "", /Refusing to mark the job done/);
    const plainDir = mountFailureMessage(ds, "yes", "/knox/crok/expense-files", false);
    assert.match(plainDir ?? "", /findmnt/);
    assert.match(plainDir ?? "", /Refusing to mark the job done/);
    assert.equal(mountFailureMessage(ds, "yes", "/knox/crok/expense-files", true), null);
    assert.equal(volumeStatusAfter("create", false, "provisioning"), "error");
    assert.equal(volumeStatusAfter("create", true, "provisioning"), "ready");
  });
  it("the doctor flag stays until a mount succeeds, and only an owner request is pending", () => {
    const owners = new Set(["owner-1"]);
    const note = (userId: string, sentence: string): MountNote => ({ userId, sentence });
    const unmounted = unmountedSentence(ds);
    const request = mountRequestSentence(ds);
    const mounted = mountedSentence(ds);
    const open = [note("agent", unmounted)];
    const asked = [note("owner-1", request), note("agent", unmounted)];
    assert.deepEqual(parseMountSentence(unmounted), { dataset: ds, kind: "unmounted" });
    assert.deepEqual(parseMountSentence("Mount request for tank/crok/expense-files."), null);
    assert.deepEqual(unmountedDatasets(open), [ds]);
    assert.deepEqual(pendingMounts(asked, owners), [ds]);
    assert.deepEqual(pendingMounts([note("dev-user", request), note("agent", unmounted)], owners), []);
    assert.deepEqual(unmountedDatasets(asked), [ds]);
    assert.deepEqual(pendingMounts([note("agent", mounted), ...asked], owners), []);
    assert.deepEqual(unmountedDatasets([note("agent", mounted), ...asked]), []);
    const failed = `Mount failed ${ds} on the host: zfs mount failed.`;
    assert.deepEqual(pendingMounts([note("agent", failed), note("owner-1", request)], owners), []);
    assert.deepEqual(unmountedDatasets([note("agent", failed), note("owner-1", request)]), [ds]);
    assert.deepEqual(pendingMounts([note("agent", unmounted), note("owner-1", request)], owners), [ds]);
    const unmountedRow = { dataset: ds, ok: false, attempted: false, message: "not mounted" };
    const mountedRow = { dataset: ds, ok: true, attempted: false, message: "mounted" };
    assert.equal(mountReportIsNew(open, unmountedRow), false);
    assert.equal(mountReportIsNew(open, mountedRow), true);
    assert.equal(mountReportIsNew([note("agent", mounted)], mountedRow), false);
    assert.equal(mountReportIsNew([], unmountedRow), true);
  });
  it("a Mount click after Mounted is logged still clears when the attempt is written", () => {
    const owners = new Set(["owner-1"]);
    const note = (userId: string, sentence: string): MountNote => ({ userId, sentence });
    const request = mountRequestSentence(ds);
    const mounted = mountedSentence(ds);
    const clicked = [note("owner-1", request), note("agent", mounted)];
    const attempt = { dataset: ds, ok: true, attempted: true, message: "mounted" };
    assert.equal(mountReportIsNew(clicked, attempt), true);
    const written = [note("agent", mounted), ...clicked];
    assert.deepEqual(pendingMounts(written, owners), []);
    assert.equal(mountReportIsNew(written, attempt), false);
  });
  it("the same mount failure is logged once after a click and is not retried", () => {
    const owners = new Set(["owner-1"]);
    const note = (userId: string, sentence: string): MountNote => ({ userId, sentence });
    const request = mountRequestSentence(ds);
    const reason = "filesystem is already mounted";
    const failed = mountFailedSentence(ds, reason);
    const attempt = { dataset: ds, ok: false, attempted: true, message: reason };
    const clicked = [note("owner-1", request), note("agent", failed)];
    assert.equal(mountReportIsNew(clicked, attempt), true);
    const written = [note("agent", failed), ...clicked];
    assert.deepEqual(pendingMounts(written, owners), []);
    assert.equal(mountReportIsNew(written, attempt), false);
    assert.deepEqual(unmountedDatasets(written), [ds]);
  });
  it("rejects a mount report that names anything other than a knox/crok file dataset", () => {
    const row = { dataset: ds, ok: false, attempted: false, message: `${ds} canmount is on but it is not mounted on the host.` };
    assert.deepEqual(parseMountReport({ mounts: [row] }), [row]);
    assert.throws(() => parseMountReport({ mounts: [{ dataset: "tank/crok/x-files", ok: false, attempted: false, message: "" }] }));
    assert.throws(() => parseMountReport({ mounts: [{ dataset: ds, ok: "yes", attempted: false }] }));
    assert.throws(() => parseMountReport({}));
  });
});
