import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyExpiry, configuredRetention, sweepKeeps } from "./file-expiry.ts";
import { installVolumeHost, memoryVolumeHost } from "./module-volume.ts";

const where = { dataset: "knox/crok/engineering-files", shopId: "shop-a" };

describe("file expiry sweep", () => {
  it("keeps a referenced drawing with an old sidecar, an unconfigured object, and ambiguous metadata", () => {
    const host = memoryVolumeHost();
    installVolumeHost(host);
    const now = Math.floor(Date.now() / 1000);
    host.store.set(`${where.dataset}\0${where.shopId}\0drawkey01`, Buffer.from("AC1032"));
    host.plantSidecar(where, "drawkey01", "1700000000");
    host.store.set(`${where.dataset}\0${where.shopId}\0plain0001`, Buffer.from("plain"));
    host.store.set(`${where.dataset}\0${where.shopId}\0ambig001`, Buffer.from("amb"));
    host.plantSidecar(where, "ambig001", "retain later");
    host.store.set(`${where.dataset}\0${where.shopId}\0dropkeep1`, Buffer.from("sealed"));
    host.plantSidecar(where, "dropkeep1", `retain ${now - 50}`);

    assert.equal(classifyExpiry("1700000000").kind, "ambiguous");
    assert.equal(classifyExpiry("2100000000").kind, "ambiguous");
    assert.equal(classifyExpiry("retain later").kind, "ambiguous");
    assert.equal(classifyExpiry(null).kind, "absent");
    assert.equal(sweepKeeps(classifyExpiry("1700000000"), now, true), true);
    assert.equal(sweepKeeps(classifyExpiry("retain later"), now, false), true);
    assert.equal(sweepKeeps(configuredRetention(now - 50).mode === "retain" ? { kind: "retain", until: now - 50 } : { kind: "ambiguous" }, now, false), false);

    const removed = host.sweep(now + 10 * 365 * 24 * 3600, new Set(["drawkey01"]));
    assert.equal(removed, 1);
    assert.equal(host.store.has(`${where.dataset}\0${where.shopId}\0drawkey01`), true);
    assert.equal(host.store.has(`${where.dataset}\0${where.shopId}\0plain0001`), true);
    assert.equal(host.store.has(`${where.dataset}\0${where.shopId}\0ambig001`), true);
    assert.equal(host.store.has(`${where.dataset}\0${where.shopId}\0dropkeep1`), false);
    assert.equal(host.deletes.some((row) => row.key === "dropkeep1" && row.reason === "retain-expired"), true);
    installVolumeHost(null);
  });

  it("does not sweep a retain marker that is still in the future", () => {
    const host = memoryVolumeHost();
    const now = Math.floor(Date.now() / 1000);
    host.store.set(`${where.dataset}\0${where.shopId}\0dropkeep2`, Buffer.from("sealed"));
    host.plantSidecar(where, "dropkeep2", `retain ${now + 3600}`);
    assert.equal(host.sweep(now), 0);
    assert.equal(host.store.has(`${where.dataset}\0${where.shopId}\0dropkeep2`), true);
  });
});
