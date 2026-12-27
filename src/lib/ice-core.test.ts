import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ICE_TTL_SECONDS, iceConfigFor, iceResponse, turnCredential } from "./ice-core.ts";

const env = { TURN_SECRET: "s3cret-test", TURN_URLS: "turn:turn.example.test:3478?transport=udp,turn:turn.example.test:3478?transport=tcp,turns:turn.example.test:5349?transport=tcp" };
const now = 1_760_000_000_000;

describe("TURN REST credentials", () => {
  it("username is expiry:userId and credential is base64 HMAC-SHA1", () => {
    const c = turnCredential("k", "user-1", 1000);
    assert.equal(c.username, `${1000 + ICE_TTL_SECONDS}:user-1`);
    assert.equal(c.credential, createHmac("sha1", "k").update(c.username).digest("base64"));
  });
  it("strips colons from the user id", () => {
    assert.match(turnCredential("k", "a:b", 0).username, /^\d+:ab$/);
  });
  it("returns STUN plus TURN with ~1h expiry, never the secret", () => {
    const cfg = iceConfigFor(env, "u1", now);
    assert.equal(cfg.turn, true);
    assert.equal(cfg.iceServers.length, 2);
    assert.equal(cfg.iceServers[1].urls.length, 3);
    assert.equal(cfg.expiresAt, (Math.floor(now / 1000) + 3600) * 1000);
    assert.ok(cfg.iceServers[0].urls.includes("stun:turn.example.test:3478"));
    assert.ok(!JSON.stringify(cfg).includes("s3cret-test"));
  });
  it("falls back to STUN only when TURN is not configured", () => {
    for (const e of [{}, { TURN_URLS: env.TURN_URLS }, { TURN_SECRET: "x" }]) {
      const cfg = iceConfigFor(e, "u1", now);
      assert.equal(cfg.turn, false);
      assert.equal(cfg.iceServers.length, 1);
      assert.ok(cfg.iceServers.every((s) => !s.credential));
    }
  });
});

describe("/api/ice auth", () => {
  it("refuses signed-out requests", async () => {
    const r = iceResponse(null, env, now);
    assert.equal(r.status, 401);
    assert.ok(!(await r.text()).includes("s3cret"));
  });
  it("serves signed-in users with no-store", async () => {
    const r = iceResponse("u1", env, now);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("cache-control") ?? "", /no-store/);
    const body = await r.json();
    assert.equal(body.turn, true);
  });
});
