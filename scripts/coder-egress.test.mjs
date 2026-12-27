import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";

const script = join(import.meta.dirname, "..", "ops", "coder", "egress", "coder-egress.sh");

function render(mode, env = {}) {
  const res = spawnSync("sh", [script, "render", mode], {
    env: { PATH: process.env.PATH, CROK_CODER_EGRESS_CONF: "/nonexistent", ...env },
    encoding: "utf8",
  });
  return res;
}

describe("coder egress allowlist", () => {
  it("log mode allows the gateway, Forgejo and DNS, and logs then passes the rest", () => {
    const res = render("log");
    assert.equal(res.status, 0, res.stderr);
    const out = res.stdout;
    assert.match(out, /table bridge crok_coder_egress/);
    assert.match(out, /elements = \{ 192\.0\.2\.31 \. 11443, 192\.0\.2\.27 \. 443 \}/);
    assert.match(out, /iifname \{ "veth885i0", "fwpr885p0" \} jump coder_out/);
    assert.match(out, /ip daddr 192\.0\.2\.1 udp dport 53 accept/);
    assert.match(out, /log prefix "crok-coder-egress: "/);
    const tail = out.trim().split("\n").slice(-3).join("\n");
    assert.match(tail, /^\s+accept$/m);
    assert.doesNotMatch(out, /\bdrop\b/);
  });

  it("enforce mode drops everything not on the list", () => {
    const res = render("enforce");
    assert.equal(res.status, 0, res.stderr);
    const tail = res.stdout.trim().split("\n").slice(-3).join("\n");
    assert.match(tail, /^\s+drop$/m);
  });

  it("adds the queue only when it is set, and refuses malformed values", () => {
    assert.doesNotMatch(render("log").stdout, /192\.0\.2\.32/);
    assert.match(render("log", { CODER_QUEUE: ["192", "168", "15", "32"].join(".") + ":443" }).stdout, new RegExp(["192", "168", "15", "32"].join("\.") + " \. 443"));
    assert.notEqual(render("log", { CODER_QUEUE: "crok.us.com:443" }).status, 0);
    assert.notEqual(render("log", { CODER_DNS: "1.1.1.1; flush ruleset" }).status, 0);
    assert.notEqual(render("log", { CODER_IFACES: "veth885i0 \"x\"" }).status, 0);
    assert.notEqual(render("open").status, 0);
  });
});
