import { test } from "node:test";
import assert from "node:assert/strict";
import { authMode, brokerEnabled, lockoutState, mfaRequiredForRequests, signUpRefusal } from "./auth-mode.ts";
import { fallbackOwnerEmails } from "../shop.ts";

test("password and authenticator are the default", () => {
  assert.equal(authMode({}), "local");
  assert.equal(brokerEnabled({}), false);
  assert.equal(authMode({ CROK_INSTALL: "1" }), "local");
  assert.equal(authMode({ CROK_AUTH_MODE: "local" }), "local");
  assert.equal(brokerEnabled({ CROK_AUTH_MODE: "broker" }), true);
  assert.equal(brokerEnabled({ CROK_AUTH_BROKER: "1" }), true);
});
test("installs use local sign-in", () => {
  assert.equal(authMode({ CROK_INSTALL: "1" }), "local");
  assert.equal(authMode({ CROK_AUTH_MODE: "local" }), "local");
  assert.equal(authMode({ CROK_AUTH_MODE: "broker", CROK_INSTALL: "1" }), "broker");
  assert.equal(brokerEnabled({ CROK_AUTH_MODE: "local" }), false);
  assert.equal(brokerEnabled({ CROK_AUTH_MODE: "local", CROK_AUTH_BROKER: "1" }), true);
});
test("auth-off dev does not require the authenticator cookie", () => {
  assert.equal(mfaRequiredForRequests({ CROK_AUTH_MODE: "local", VITE_AUTH_ENABLED: "false" }), false);
  assert.equal(mfaRequiredForRequests({ CROK_AUTH_MODE: "local", CROK_DEMO_MODE: "1" }), false);
  assert.equal(mfaRequiredForRequests({ CROK_AUTH_MODE: "broker" }), false);
  assert.equal(mfaRequiredForRequests({ CROK_AUTH_MODE: "local" }), true);
  assert.equal(mfaRequiredForRequests({}), true);
});
test("lockout", () => {
  assert.equal(lockoutState(undefined).locked, false);
  const now = Date.now();
  assert.deepEqual(lockoutState({ fails: 5, locked_until: new Date(now + 5 * 60_000) }, now), { locked: true, retryMin: 5 });
  assert.equal(lockoutState({ fails: 5, locked_until: new Date(now - 1) }, now).locked, false);
});
test("owners can't self-register in local mode", () => {
  assert.ok(signUpRefusal("local", true));
  assert.equal(signUpRefusal("local", false), null);
  assert.ok(signUpRefusal("broker", true), "owners cannot self-register on crok.us.com either");
  assert.equal(signUpRefusal("broker", false), null);
});
test("no built-in owner on local installs", () => {
  const keep = { ...process.env };
  delete process.env.CROK_OWNER_EMAILS;
  process.env.CROK_AUTH_MODE = "local";
  assert.deepEqual(fallbackOwnerEmails(), []);
  delete process.env.CROK_AUTH_MODE;
  assert.deepEqual(fallbackOwnerEmails(), [], "default sign-in has no built-in owner");
  process.env.CROK_AUTH_MODE = "broker";
  assert.deepEqual(fallbackOwnerEmails(), []);
  process.env = keep;
});

test("clientIp trusts Cloudflare only from the local proxy", async () => {
  const { clientIp } = await import("../demo/demo-core.ts");
  const spoofed = new Headers({ "cf-connecting-ip": "198.51.100.8", "x-real-ip": "198.51.100.9", "x-forwarded-for": "198.51.100.9, 203.0.113.1" });
  assert.equal(clientIp(spoofed, "203.0.113.10"), "203.0.113.10");
  assert.equal(clientIp(spoofed, "127.0.0.1"), "198.51.100.8");
  assert.equal(clientIp(spoofed, "::1"), "198.51.100.8");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.9, 203.0.113.1" }), "127.0.0.1"), "127.0.0.1");
  assert.equal(clientIp(new Headers({ "x-real-ip": "198.51.100.9" }), "203.0.113.10"), "203.0.113.10");
  assert.equal(clientIp(spoofed, ""), "unknown");
});
