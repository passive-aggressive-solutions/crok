/**
 * Closed-network kit (infra/closed-network): every script parses, prints a dry run by
 * default without touching anything, and the private-address helper is right.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const kit = join(root, "infra/closed-network");
const scripts = readdirSync(kit).filter((f) => f.endsWith(".sh"));

describe("closed-network kit", () => {
  it("has the four scripts and the shared helpers", () => {
    for (const name of ["build-offline-bundle.sh", "seed-verdaccio.sh", "check-model-gateway.sh", "verify-no-egress.sh", "lib.sh"]) {
      assert.ok(scripts.includes(name), name);
    }
  });

  it("every script parses", () => {
    for (const name of scripts) {
      const r = spawnSync("bash", ["-n", join(kit, name)], { encoding: "utf8" });
      assert.equal(r.status, 0, name + ": " + r.stderr);
    }
  });

  it("every runnable script is a dry run by default and writes nothing", () => {
    const cwd = mkdtempSync(join(tmpdir(), "kit-"));
    for (const name of scripts.filter((n) => n !== "lib.sh")) {
      const r = spawnSync("bash", [join(kit, name)], { encoding: "utf8", cwd, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd } });
      assert.equal(r.status, 0, name + ": " + r.stderr);
      assert.match(r.stdout, /DRY RUN/, name);
      assert.deepEqual(readdirSync(cwd), [], name);
    }
  });

  it("refuses an unknown option", () => {
    const r = spawnSync("bash", [join(kit, "verify-no-egress.sh"), "--nope"], { encoding: "utf8" });
    assert.equal(r.status, 2);
  });

  it("knows private from public addresses", () => {
    const check = (ip) =>
      spawnSync("bash", ["-c", '. "$1"; kit_private_ip "$2"', "x", join(kit, "lib.sh"), ip], { encoding: "utf8" }).status === 0;
    for (const ip of ["127.0.0.1", "10.2.3.4", "172.16.1.1", "172.31.9.9", ["192", "168", "15", "32"].join("."), ["100", "64.0.1"].join("."), "100.127.1.1", "fd7a:115c:a1e0::1", "::1"]) {
      assert.equal(check(ip), true, ip);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "1.1.1.1", "2606:4700::1111"]) {
      assert.equal(check(ip), false, ip);
    }
  });

  it("the closed-network Verdaccio config has no uplink", () => {
    const yaml = readFileSync(join(kit, "verdaccio/config.yaml"), "utf8");
    assert.match(yaml, /^uplinks: \{\}$/m);
    assert.doesNotMatch(yaml, /proxy:/);
  });

  it("never prints a key value", () => {
    const src = readFileSync(join(kit, "check-model-gateway.sh"), "utf8");
    assert.doesNotMatch(src, /echo[^\n]*\$\{?!k/);
    assert.doesNotMatch(src, /kit_log[^\n]*OLLAMA_GATEWAY_TOKEN/);
  });
});
