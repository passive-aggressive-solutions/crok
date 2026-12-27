import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentTokenOk, isStale, parseUsageReport, usageLevel, usagePct } from "./storage-usage-core.ts";

const good = {
  node: "node2",
  pools: [{ name: "knox", size: "72000000000000", alloc: "1000", free: "71999999999000", health: "ONLINE" }],
  datasets: [{ name: "knox/crok/jobs-files", used: "2048", avail: "1024", quota: "-" }],
};

describe("storage usage: agent report", () => {
  it("parses zpool/zfs numbers", () => {
    const r = parseUsageReport(good);
    assert.equal(r.node, "node2");
    assert.equal(r.pools[0].sizeBytes, 72000000000000);
    assert.equal(r.datasets[0].usedBytes, 2048);
    assert.equal(r.datasets[0].quotaBytes, 0);
  });
  it("rejects unknown nodes, bad names and non-numbers", () => {
    assert.throws(() => parseUsageReport({ ...good, node: "evil" }));
    assert.throws(() => parseUsageReport({ ...good, pools: [{ ...good.pools[0], name: "a;rm -rf" }] }));
    assert.throws(() => parseUsageReport({ ...good, datasets: [{ ...good.datasets[0], used: "-5" }] }));
    assert.throws(() => parseUsageReport(null));
  });
  it("unknown health becomes UNKNOWN", () => {
    assert.equal(parseUsageReport({ ...good, pools: [{ ...good.pools[0], health: "weird" }] }).pools[0].health, "UNKNOWN");
  });
});

describe("storage usage: levels", () => {
  it("warns at 80%, red at 95%", () => {
    assert.equal(usageLevel(null, 100), "unknown");
    assert.equal(usageLevel(79, 100), "ok");
    assert.equal(usageLevel(80, 100), "warn");
    assert.equal(usageLevel(95, 100), "full");
    assert.equal(usagePct(200, 100), 100);
  });
  it("stale after 20 minutes", () => {
    const now = Date.parse("2026-10-13T12:00:00Z");
    assert.equal(isStale("2026-10-13T11:50:00Z", now), false);
    assert.equal(isStale("2026-10-13T11:30:00Z", now), true);
    assert.equal(isStale(null, now), true);
  });
});

describe("storage usage: auth", () => {
  const t = "x".repeat(32);
  it("needs a long configured token and exact bearer match", () => {
    assert.equal(agentTokenOk(`Bearer ${t}`, t), true);
    assert.equal(agentTokenOk(`Bearer ${t}y`, t), false);
    assert.equal(agentTokenOk(t, t), false);
    assert.equal(agentTokenOk(null, t), false);
    assert.equal(agentTokenOk("Bearer short", "short"), false);
    assert.equal(agentTokenOk(`Bearer ${t}`, undefined), false);
  });
});

describe("storage reporter stays read-only", () => {
  it("crok-storage-report.sh only lists, never creates or changes", () => {
    const s = readFileSync(new URL("../../scripts/crok-storage-report.sh", import.meta.url), "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    assert.match(s, /zpool list/);
    assert.match(s, /zfs list/);
    for (const bad of [/zfs (create|set|destroy|snapshot|send|recv|rename|mount|rollback|promote|inherit)/, /zpool (create|add|destroy|set)/, /\bpct\b/, /\bpvesh\b/, /qm /, /volume-agent/]) {
      assert.doesNotMatch(s, bad);
    }
  });
});

describe("volume agent (phases 3-5) may only create, set quota, snapshot, list, clone, send/recv, mount a known file dataset, and prune its own auto snapshots", () => {
  const raw = readFileSync(new URL("../../scripts/crok-volume-agent.py", import.meta.url), "utf8");
  const code = raw.replace(/"""[\s\S]*?"""/g, "").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  it("the only zfs verbs are create, set quota, get, list, snapshot, clone, send, recv and mount", () => {
    const verbs = [...code.matchAll(/\[ZFS, "([a-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(verbs)].sort(), ["clone", "create", "destroy", "get", "list", "mount", "recv", "send", "set", "snapshot"]);
    assert.match(code, /\[ZFS, "set", f"quota=\{quota\}", ds\]/);
    assert.match(code, /\[ZFS, "create", "-o", f"quota=\{quota\}", "-o", "compression=lz4", ds\]/);
    assert.match(code, /\[ZFS, "snapshot"/);
    assert.match(code, /\[ZFS, "clone"/);
    assert.match(code, /\[ZFS, "send"/);
    assert.match(code, /\[ZFS, "recv", "-u"/);
  });
  it("the only destroy is one agent-made (auto or repl) snapshot by full name, behind the guards", () => {
    const destroys = [...code.matchAll(/destroy/g)].length;
    const calls = [...code.matchAll(/\[ZFS, "destroy"[^\]]*\]/g)].map((m) => m[0]);
    assert.deepEqual(calls, ['[ZFS, "destroy", full]']);
    assert.match(code, /full = f"\{ds\}@\{name\}"/);
    assert.match(code, /AUTO_RE = re\.compile\(r"\^crok-auto-\(hourly\|daily\|monthly\)-\[0-9\]\{12\}\$"\)/);
    const fn = code.slice(code.indexOf("def destroy_own_snapshot"), code.indexOf("def repl_cleanup_enabled"));
    assert.match(fn, /in_parent\(node, ds\)/);
    assert.match(fn, /AUTO_RE\.match\(name/);
    assert.match(fn, /REPL_RE\.match\(name/);
    assert.match(code, /REPL_RE = re\.compile\(r"\^crok-repl-\[0-9\]\{12\}\$"\)/);
    assert.match(fn, /snapshot_has_clones\(full\)/);
    assert.ok(fn.indexOf("snapshot_has_clones") < fn.indexOf('"destroy"'));
    // destroy appears only in that function (def name, the argv, and the prune caller)
    assert.equal(destroys, [...code.matchAll(/destroy_own_snapshot|ZFS, "destroy"/g)].length);
    for (const bad of [/"-r"/, /"-R"/, /"-f"/, /destroy", "-/]) assert.doesNotMatch(code, bad, String(bad));
  });
  it("prune_plan keeps the newest N per tier and never picks manual or odd names", async () => {
    const { spawnSync } = await import("node:child_process");
    const path = new URL("../../scripts/crok-volume-agent.py", import.meta.url).pathname;
    const py = `import importlib.util as u, json
s = u.spec_from_file_location("a", ${JSON.stringify(path)}); m = u.module_from_spec(s); s.loader.exec_module(m)
sn = [("crok-auto-hourly-2026101410%02d" % i, i, "0") for i in range(5)]
sn += [("crok-manual-202610140000", 0, "0"), ("crok-auto-daily-202610140000", 1, "0"), ("crok-auto-daily-202610130000", 0, "0"), ("crok-auto-hourly-x", 0, "0"), ("keep-me", 0, "0")]
print(json.dumps([m.prune_plan(sn, {"hourly": 2, "daily": 0, "monthly": 3}), m.prune_plan(sn, {"hourly": 0}), m.prune_plan(sn, {"daily": 1, "hourly": True})]))`;
    const r = spawnSync("python3", ["-c", py], { encoding: "utf8" });
    if (r.error) return; // no python3 on this machine
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), [
      ["crok-auto-hourly-202610141002", "crok-auto-hourly-202610141001", "crok-auto-hourly-202610141000"],
      [],
      ["crok-auto-daily-202610130000"],
    ]);
  });
  it("stale crok-repl cleanup: flag defaults on, only older repl snaps than the new base", async () => {
    const { spawnSync } = await import("node:child_process");
    const path = new URL("../../scripts/crok-volume-agent.py", import.meta.url).pathname;
    const py = `import importlib.util as u, json, os
s = u.spec_from_file_location("a", ${JSON.stringify(path)}); m = u.module_from_spec(s); s.loader.exec_module(m)
sn = [("crok-repl-202610140100", 1, "0"), ("crok-auto-hourly-202610140100", 2, "0"), ("crok-repl-202610140200", 3, "0"),
      ("crok-manual-202610140000", 4, "0"), ("crok-move-202610140300", 5, "0"), ("crok-repl-x", 6, "0"),
      ("crok-repl-202610140400", 7, "0"), ("crok-repl-202610140500", 8, "0")]
os.environ.pop("CROK_REPL_CLEANUP", None); d = m.repl_cleanup_enabled()
os.environ["CROK_REPL_CLEANUP"] = "0"; off = m.repl_cleanup_enabled()
os.environ["CROK_REPL_CLEANUP"] = "off"; off2 = m.repl_cleanup_enabled()
print(json.dumps([d, off, off2, m.repl_cleanup_plan(sn, "crok-repl-202610140400"), m.repl_cleanup_plan(sn, ""),
  m.repl_cleanup_plan(sn, "crok-repl-202610149999"), m.repl_cleanup_plan(sn, "crok-auto-hourly-202610140100"),
  m.destroy_own_snapshot("node2", "knox/crok/jobs-files", "crok-manual-202610140000")[0],
  m.destroy_own_snapshot("node2", "rpool/data", "crok-repl-202610140100")[0]]))`;
    const r = spawnSync("python3", ["-c", py], { encoding: "utf8" });
    if (r.error) return; // no python3 on this machine
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), [true, false, false, ["crok-repl-202610140100", "crok-repl-202610140200"], [], [], [], false, false]);
  });
  it("send_recv reports both sides and uses the /etc key, never /root/.ssh", async () => {
    assert.doesNotMatch(code, /\/root\/\.ssh/);
    const { spawnSync } = await import("node:child_process");
    const path = new URL("../../scripts/crok-volume-agent.py", import.meta.url).pathname;
    const py = `import importlib.util as u, json
s = u.spec_from_file_location("a", ${JSON.stringify(path)}); m = u.module_from_spec(s); s.loader.exec_module(m)
print(json.dumps([m.send_recv_message(0, "", 0, "", True),
  m.send_recv_message(1, "broken pipe", 255, "Permission denied (publickey).", True),
  m.send_recv_message(0, "", 1, "cannot receive: dataset exists", False),
  m.recv_command("tank/crok-replicas/x", "root@node1", "/nonexistent"),
  m.recv_command("tank/crok-replicas/x", "root@node1", "/etc/hostname"),
  m.REPL_KEY]))`;
    const r = spawnSync("python3", ["-c", py], { encoding: "utf8" });
    if (r.error) return;
    assert.equal(r.status, 0, r.stderr);
    const [okm, both, recvOnly, noKey, withKey, key] = JSON.parse(r.stdout);
    assert.deepEqual(okm, [true, "ok"]);
    assert.equal(both[0], false);
    assert.match(both[1], /ssh\/zfs recv rc=255.*Permission denied/);
    assert.match(both[1], /zfs send rc=1: broken pipe/);
    assert.match(recvOnly[1], /^zfs recv rc=1: cannot receive/);
    assert.ok(!noKey.includes("-i"));
    assert.equal(noKey[1], "-F");
    assert.equal(noKey[2], "/etc/ssh/ssh_config");
    assert.equal(withKey[1], "-F");
    assert.equal(withKey[2], "/etc/ssh/ssh_config");
    assert.equal(withKey[withKey.indexOf("-i") + 1], "/etc/hostname");
    assert.equal(withKey[withKey.indexOf("-i") + 3], "IdentitiesOnly=yes");
    assert.equal(key, "/etc/crok-volume-agent/repl_ed25519");
  });
  it("never destroys a dataset, rolls back, unmounts or touches containers", () => {
    // send/recv are allowed for replicate and move (phase 5). The only mount is `zfs mount` of a known file dataset.
    for (const bad of [/rename/, /rollback/, /unmount/, /umount/, /promote/, /zpool/, /\bpct\b/, /pvesh/, /\bqm\b/, /shell=True/, /os\.system/, /\brm\b/]) {
      assert.doesNotMatch(code, bad, String(bad));
    }
    assert.deepEqual([...code.matchAll(/\[ZFS, "mount"[^\]]*\]/g)].map((m) => m[0]), ['[ZFS, "mount", ds]']);
    // recv never force-rolls the destination
    assert.doesNotMatch(code, /recv", "-F"/);
    assert.doesNotMatch(code, /recv", "-f"/);
  });
  it("is the only script that runs zfs create, set, snapshot, clone, send or recv", async () => {
    const { readdirSync } = await import("node:fs");
    const dir = new URL("../../scripts/", import.meta.url);
    for (const f of readdirSync(dir)) {
      if (!/\.(sh|py|mjs|js)$/.test(f) || f === "crok-volume-agent.py") continue;
      const s = readFileSync(new URL(f, dir), "utf8");
      assert.doesNotMatch(s, /zfs (create|set|destroy|snapshot|clone|send|recv)|ZFS, "(create|set|destroy|snapshot|clone|send|recv)"/, f);
    }
  });
});
