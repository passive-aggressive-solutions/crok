import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultPool, defaultQuotaGb, formatBytes, gbToBytes, mappingConflicts, needsVolumeWarning, poolsForNode, validateVolume, type VolumeInput, poolLabel } from "./storage-volumes-core.ts";

const base: VolumeInput = { name: "jobs-files", node: "node2", pool: "knox", dataset: "", mountPath: "", quotaGb: 500, purpose: "files", mode: "planned" };

describe("module volumes: defaults", () => {
  it("quota from module size: 50 GB / 500 GB / 2 TB", () => {
    assert.equal(defaultQuotaGb("small"), 50);
    assert.equal(defaultQuotaGb("shop"), 500);
    assert.equal(defaultQuotaGb("catalog"), 2048);
    assert.equal(defaultQuotaGb("weird"), 500);
  });
  it("Knox for files, Tank for databases and mail, tank on Atlanta", () => {
    assert.equal(defaultPool("node2", "files"), "knox");
    assert.equal(defaultPool("node2", "database"), "tank");
    assert.equal(defaultPool("node2", "mail"), "tank");
    assert.equal(defaultPool("node1", "files"), "tank");
  });
  it("pools are filtered to the node", () => {
    assert.deepEqual(poolsForNode("node2").map((p) => p.id), ["knox", "tank"]);
    assert.deepEqual(poolsForNode("node1").map((p) => p.id), ["tank"]);
  });
  it("node1 tank and node2 tank are separate pools, keyed by node", () => {
    const base = { name: "arch-one", dataset: "", mountPath: "", quotaGb: 10, purpose: "archive", mode: "planned" as const };
    assert.equal(validateVolume({ ...base, node: "node1", pool: "tank" }).node, "node1");
    assert.equal(validateVolume({ ...base, node: "node2", pool: "tank" }).node, "node2");
    assert.throws(() => validateVolume({ ...base, node: "node1", pool: "knox" }), /node1 has no knox/);
    assert.throws(() => validateVolume({ ...base, node: "node1", pool: "rpool" }), /Pick a pool/);
    assert.notEqual(poolLabel("node1", "tank"), poolLabel("node2", "tank"));
  });
  it("free space reads 'not reported yet' until the agent reports", () => {
    assert.equal(formatBytes(null), "not reported yet");
    assert.equal(formatBytes(gbToBytes(500)), "500 GB");
    assert.equal(formatBytes(gbToBytes(2048)), "2.0 TB");
  });
});

describe("module volumes: validation", () => {
  it("fills dataset and mount from the name", () => {
    const v = validateVolume(base);
    assert.equal(v.dataset, "knox/crok/jobs-files");
    assert.equal(v.mountPath, "/srv/crok/jobs-files");
    assert.equal(v.quotaBytes, gbToBytes(500));
    assert.equal(v.status, "planned");
  });
  it("adopt records status 'adopted' with the given paths", () => {
    const v = validateVolume({ ...base, name: "office", pool: "tank", dataset: "tank/subvol-821-disk-1", mountPath: "/srv/office/", mode: "adopted" });
    assert.equal(v.status, "adopted");
    assert.equal(v.mountPath, "/srv/office");
  });
  it("rejects a pool on the wrong node, bad names and paths", () => {
    assert.throws(() => validateVolume({ ...base, node: "node1" }), /node1 has no knox/);
    assert.throws(() => validateVolume({ ...base, name: "Bad Name!" }), /Name/);
    assert.throws(() => validateVolume({ ...base, dataset: "tank/crok/x" }), /start with knox/);
    assert.throws(() => validateVolume({ ...base, dataset: "knox/../etc" }), /Dataset/);
    assert.throws(() => validateVolume({ ...base, mountPath: "relative/path" }), /Mount/);
    assert.throws(() => validateVolume({ ...base, mountPath: "/srv/../etc" }), /Mount/);
    assert.throws(() => validateVolume({ ...base, quotaGb: 0 }), /Quota/);
    assert.throws(() => validateVolume({ ...base, mode: "provisioning" as never }), /add or adopt/);
  });
});

describe("module volumes: ready rule and mapping", () => {
  it("no volume is a warning, never a block on status", () => {
    assert.equal(needsVolumeWarning({ locked: false, volumeCount: 0 }), true);
    assert.equal(needsVolumeWarning({ locked: false, volumeCount: 1 }), false);
    assert.equal(needsVolumeWarning({ locked: true, volumeCount: 0 }), false);
  });
  it("one module many volumes; one volume one module", () => {
    assert.deepEqual(mappingConflicts([{ moduleId: "job", volumeIds: [1, 2] }], new Map()), []);
    assert.deepEqual(mappingConflicts([{ moduleId: "job", volumeIds: [1] }, { moduleId: "mail", volumeIds: [1] }], new Map()), [1]);
    // Moving a volume between modules in the same save is fine.
    assert.deepEqual(mappingConflicts([{ moduleId: "job", volumeIds: [] }, { moduleId: "mail", volumeIds: [1] }], new Map([[1, "job"]])), []);
    // Taking a volume from a module not in this save is refused.
    assert.deepEqual(mappingConflicts([{ moduleId: "mail", volumeIds: [1] }], new Map([[1, "job"]])), [1]);
  });
  it("migration moves pocket slugs out and keeps the column", () => {
    const sql = readFileSync(join(import.meta.dirname, "../../migrations/0048_storage_volumes.sql"), "utf8");
    assert.match(sql, /create table if not exists storage_volume/);
    assert.match(sql, /volume_id int not null unique/);
    assert.match(sql, /set legacy_pocket = volume/);
    assert.match(sql, /set volume = ''/);
    assert.doesNotMatch(sql, /drop column/i);
  });
});
