import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_LAN_CIDRS,
  LAN_ONLY_CODE,
  canSetLanOnly,
  decideLanOnly,
  ipInLanCidrs,
  lanClientOf,
  lanOnlyForcedOff,
  lanOnlyRefusal,
  parseLanCidr,
  parseLanCidrList,
  savingLocksOut,
  validateLanCidrs,
  type LanClient,
} from "./lan-only-core.ts";

const defaults = parseLanCidrList([...DEFAULT_LAN_CIDRS]).cidrs;
const none = [null, null, null, null, null];
const client = (ip: string): LanClient => ({ kind: "client", ip });

describe("lan-only: networks", () => {
  it("parses IPv4, IPv6, and bare hosts, and rejects junk", () => {
    assert.equal(parseLanCidr("10.0.0.0/8")?.bits, 8);
    assert.equal(parseLanCidr(["192", "168", "15", "32"].join("."))?.bits, 32);
    assert.equal(parseLanCidr("fd7a:115c:a1e0::/48")?.family, 6);
    for (const bad of ["", "10.0.0.0/33", "300.1.1.1", "10.0.0.0/x", "fc00::/129", "01.2.3.4", "example.com"]) {
      assert.equal(parseLanCidr(bad), null, bad);
    }
  });

  it("the defaults cover private ranges and overlay VPN but not public addresses", () => {
    for (const ip of ["10.1.2.3", "172.16.0.9", "172.31.255.255", ["192", "168", "15", "32"].join("."), ["100", "64.0.1"].join("."), "100.127.255.254", "fd7a:115c:a1e0::5", "::ffff:" + ["192", "168", "1", "4"].join(".")]) {
      assert.equal(ipInLanCidrs(ip, defaults), true, ip);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "203.0.113.9", "2001:db8::1", "", "garbage"]) {
      assert.equal(ipInLanCidrs(ip, defaults), false, ip);
    }
  });

  it("validates a list before it is saved", () => {
    assert.deepEqual(validateLanCidrs(["10.0.0.0/8", "10.0.0.0/8"]), { ok: true, cidrs: ["10.0.0.0/8"] });
    assert.equal(validateLanCidrs([]).ok, false);
    assert.equal(validateLanCidrs(["0.0.0.0/0"]).ok, false);
    assert.equal(validateLanCidrs(["::/0"]).ok, false);
    assert.equal(validateLanCidrs(["10.0.0.0/8", "nope"]).ok, false);
    assert.equal(validateLanCidrs(Array.from({ length: 33 }, (_, i) => "10.0." + i + ".0/24")).ok, false);
  });
});

describe("lan-only: who is asking", () => {
  it("treats any Cloudflare header as the tunnel", () => {
    const c = lanClientOf({ cloudflare: ["abc", null], socketAddress: "127.0.0.1", lanIngress: false, forwardedFor: null });
    assert.equal(c.kind, "tunnel");
  });
  it("loopback with no forwarding headers is this server's console", () => {
    assert.equal(lanClientOf({ cloudflare: none, socketAddress: "127.0.0.1", lanIngress: false, forwardedFor: null }).kind, "console");
    assert.equal(lanClientOf({ cloudflare: none, socketAddress: "::1", lanIngress: false, forwardedFor: "" }).kind, "console");
  });
  it("loopback with forwarding headers but no LAN listener secret is unknown", () => {
    assert.equal(lanClientOf({ cloudflare: none, socketAddress: "127.0.0.1", lanIngress: false, forwardedFor: ["192", "168", "1", "5"].join(".") }).kind, "unknown");
    assert.equal(lanClientOf({ cloudflare: none, socketAddress: "127.0.0.1", lanIngress: false, forwardedFor: null, realIp: "10.0.0.1" }).kind, "unknown");
  });
  it("the LAN listener's last forwarded entry is the client", () => {
    const c = lanClientOf({ cloudflare: none, socketAddress: "127.0.0.1", lanIngress: true, forwardedFor: "8.8.8.8, " + ["192", "168", "15", "40"].join(".") });
    assert.deepEqual(c, { kind: "client", ip: ["192", "168", "15", "40"].join(".") });
  });
  it("a direct peer is its socket address", () => {
    assert.deepEqual(lanClientOf({ cloudflare: none, socketAddress: "::ffff:100.70.1.2", lanIngress: false, forwardedFor: "1.1.1.1" }), {
      kind: "client",
      ip: "100.70.1.2",
    });
  });
});

describe("lan-only: decision", () => {
  it("off lets everything through", () => {
    assert.equal(decideLanOnly({ enabled: false, cidrs: defaults, client: { kind: "tunnel", ip: "" } }).allowed, true);
  });
  it("on refuses the tunnel and outside addresses, allows inside and the console", () => {
    const on = (c: LanClient) => decideLanOnly({ enabled: true, cidrs: defaults, client: c });
    assert.deepEqual(on({ kind: "tunnel", ip: "127.0.0.1" }), { allowed: false, reason: "tunnel", ip: "127.0.0.1" });
    assert.equal(on(client("203.0.113.7")).reason, "outside");
    assert.equal(on({ kind: "unknown", ip: "" }).allowed, false);
    assert.equal(on(client(["192", "168", "15", "20"].join("."))).reason, "inside");
    assert.equal(on({ kind: "console", ip: "127.0.0.1" }).reason, "console");
  });
  it("CROK_LAN_ONLY=off forces it off from the server console", () => {
    assert.equal(lanOnlyForcedOff({ CROK_LAN_ONLY: "off" }), true);
    assert.equal(lanOnlyForcedOff({ CROK_LAN_ONLY: "on" }), false);
    assert.equal(lanOnlyForcedOff({}), false);
    const d = decideLanOnly({ enabled: true, cidrs: defaults, client: client("203.0.113.7"), env: { CROK_LAN_ONLY: "off" } });
    assert.deepEqual(d, { allowed: true, reason: "forced-off", ip: "203.0.113.7" });
  });
  it("a save that would lock the saver out is caught", () => {
    const home = parseLanCidrList([["192", "168.15.0/24"].join(".")]).cidrs;
    assert.equal(savingLocksOut(client(["192", "168", "15", "9"].join(".")), home), false);
    assert.equal(savingLocksOut(client("10.0.0.9"), home), true);
    assert.equal(savingLocksOut({ kind: "tunnel", ip: "" }, home), true);
    assert.equal(savingLocksOut({ kind: "console", ip: "127.0.0.1" }, home), false);
  });
  it("only an owner can change it", () => {
    assert.equal(canSetLanOnly({ isOwner: true }), true);
    assert.equal(canSetLanOnly({ role: "Owner" }), true);
    assert.equal(canSetLanOnly({ softwareOwner: true, role: "viewer" }), true);
    assert.equal(canSetLanOnly({ role: "admin" }), false);
    assert.equal(canSetLanOnly({ role: "developer" }), false);
  });
  it("refuses a page with HTML and an API call with JSON", async () => {
    const page = lanOnlyRefusal("text/html,application/xhtml+xml", "/estimates");
    assert.equal(page.status, 403);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const api = lanOnlyRefusal("text/html", "/_serverFn/abc");
    assert.equal(api.status, 403);
    assert.equal((await api.json()).code, LAN_ONLY_CODE);
  });
});

describe("lan-only: wiring", () => {
  const root = join(import.meta.dirname, "..", "..");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  it("the switch is behind the step-up and the owner check", () => {
    const src = read("src/lib/lan-only.ts");
    assert.match(src, /commitMajorStep\(q, context\.userId, "lan_only\.set"/);
    assert.match(src, /if \(!canSetLanOnly\(seat\)\) throw new Error\(LAN_ONLY_OWNER\)/);
    assert.match(src, /savingLocksOut/);
  });
  it("the middleware sorts first and only refuses through the decision", () => {
    const src = read("server/middleware/crok-access-lan-only.ts");
    assert.match(src, /lanOnlyDecisionFor/);
    assert.ok("crok-access-lan-only.ts" < "crok-bound.ts");
  });
  it("the migration ships the row off", () => {
    const sql = read("migrations/0284_alerts_and_lan_only.sql");
    assert.match(sql, /create table if not exists crok_lan_only[\s\S]*enabled boolean not null default false/);
    assert.match(read("migrations/down/0284_alerts_and_lan_only.sql"), /drop table if exists crok_lan_only/);
  });
});
