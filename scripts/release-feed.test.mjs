// Installer phase 7: release site scripts (signed apt repo, release feed, install.sh).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFeed } from "../packaging/release/feed.mjs";

const root = join(import.meta.dirname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");

describe("phase 7: release feed", () => {
  it("lists versions with sha256, newest first, keeps first-publish dates", () => {
    const site = mkdtempSync(join(tmpdir(), "crok-site-"));
    for (const v of ["0.1.0", "0.2.0"]) {
      const d = join(site, "releases", v);
      mkdirSync(d, { recursive: true });
      for (const a of ["amd64", "arm64"]) {
        writeFileSync(join(d, `crok_${v}_${a}.deb`), `deb ${v} ${a}`);
        writeFileSync(join(d, `crok_${v}_${a}.deb.sha256`), `${"a".repeat(64)}  crok_${v}_${a}.deb\n`);
      }
    }
    mkdirSync(join(site, "releases", "latest"));
    writeFileSync(join(site, "releases", "index.json"), JSON.stringify({ releases: [{ version: "0.1.0", published: "2026-01-01T00:00:00.000Z" }] }));
    const feed = buildFeed(site, "0.2.0", "stable", new Date("2026-10-15T00:00:00Z"));
    assert.equal(feed.latest, "0.2.0");
    assert.deepEqual(feed.releases.map((r) => r.version), ["0.2.0", "0.1.0"]);
    assert.equal(feed.releases[1].published, "2026-01-01T00:00:00.000Z");
    assert.equal(feed.releases[0].files.length, 2);
    assert.equal(feed.releases[0].files[0].sha256, "a".repeat(64));
    assert.equal(feed.releases[0].files[0].url, "releases/0.2.0/crok_0.2.0_amd64.deb");
    assert.equal(feed.apt.keyring, "crok-archive-keyring.gpg");
  });
});

describe("phase 7: signed repo scripts", () => {
  it("make-release signs Release, refuses in-repo keys/sites and republishing changed debs", () => {
    const s = read("packaging/release/make-release.sh");
    assert.match(s, /--clearsign --output "\$dist\/InRelease"/);
    assert.match(s, /--detach-sign --output "\$dist\/Release\.gpg"/);
    assert.match(s, /refusing: signing key must live outside the repo/);
    assert.match(s, /refusing: the site directory must live outside the repo/);
    assert.match(s, /already published with different contents/);
    assert.match(s, /CROK_GPG_KEY_ID.*--unsigned/);
    assert.match(s, /Valid-Until/);
    assert.doesNotMatch(s, /--export-secret/);
  });
  it("publish uploads files before indexes and refuses an unsigned repo", () => {
    const s = read("packaging/release/publish.sh");
    assert.match(s, /refusing to publish/);
    const at = (x) => { const i = s.indexOf(`put "$site/${x}`); assert.ok(i > 0, x); return i; };
    assert.ok(at("apt/pool/") < at("apt/dists/"));
    assert.ok(at("apt/dists/") < at("releases/latest/"));
    assert.doesNotMatch(s, /--delete/);
  });
  it("bootstrap pins the apt key by fingerprint and uses signed-by", () => {
    const s = read("packaging/bootstrap.sh");
    assert.match(s, /^CROK_APT_FINGERPRINT=\$\{CROK_APT_FINGERPRINT:-\}$/m);
    assert.match(s, /fingerprint mismatch/);
    assert.match(s, /Signed-By: \/usr\/share\/keyrings\/crok-archive-keyring\.gpg/);
    assert.match(s, /apt-get install -y -q crok$/m);
    assert.doesNotMatch(s, /trusted=yes/);
  });
  it("crok update uses the apt repo when configured, still backs up and health-checks", () => {
    const s = read("packaging/lib/update.sh");
    assert.match(s, /\/etc\/apt\/sources\.list\.d\/crok\.sources/);
    assert.match(s, /apt-get download -q "crok=\$cand"/);
    assert.match(s, /apt_verified=1/);
    assert.match(s, /pre-update-/);
  });
  it("CI only drafts unsigned releases; no signing secrets in the workflow", () => {
    const s = read(".github/workflows/release.yml");
    assert.match(s, /--draft/);
    assert.doesNotMatch(s, /secrets\.|gpg |minisign -S/);
  });
});
