import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const pkg = readFileSync(join(root, "packaging/lib/db-tune.sh"), "utf8");
const repo = readFileSync(join(root, "scripts/db-tune.sh"), "utf8");

describe("crok db tune", () => {
  it("is the same script in the package and the repo", () => {
    assert.equal(pkg, repo);
  });
  it("writes the four visibility settings and does not restart or reload Postgres", () => {
    for (const line of [
      "shared_preload_libraries = '${want_preload}'",
      "log_min_duration_statement = 500ms",
      "track_io_timing = on",
      "idle_in_transaction_session_timeout = 60s",
    ]) {
      assert.ok(pkg.includes(line), line);
    }
    for (const raw of pkg.split("\n")) {
      const code = raw.replace(/#.*/, "").trim();
      if (/^(echo|printf)\b/.test(code)) continue;
      assert.doesNotMatch(code, /\bsystemctl\s+(restart|reload)\b/);
      assert.doesNotMatch(code, /\bpg_ctlcluster\b/);
    }
    assert.match(pkg, /next: systemctl restart postgresql/);
    assert.match(pkg, /this script did not restart Postgres/);
  });
  it("is what setup db and crok db tune run", () => {
    const setup = readFileSync(join(root, "packaging/lib/setup-db.sh"), "utf8");
    const cli = readFileSync(join(root, "packaging/bin/crok"), "utf8");
    assert.match(setup, /db-tune\.sh/);
    assert.match(cli, /crok db tune/);
    assert.match(cli, /db-tune\.sh/);
  });
});
