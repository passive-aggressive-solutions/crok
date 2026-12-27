import { test } from "node:test";
import assert from "node:assert/strict";
import { needsReseal, openSecret, resealIfNeeded, resealSecret, sealSecret } from "./system-mail-secret.ts";

const env = { CROK_SECRET_KEY: "k".repeat(32) };
test("seal/open round trip, no plaintext, tamper fails", () => {
  const s = sealSecret("hunter2-smtp", env);
  assert.ok(!s.includes("hunter2"));
  assert.equal(openSecret(s, env), "hunter2-smtp");
  assert.throws(() => openSecret(s, { CROK_SECRET_KEY: "z".repeat(32) }));
  assert.throws(() => sealSecret("x", { CROK_SECRET_KEY: "short" }));
});

test("a later CROK_SECRET_KEY still opens a BETTER_AUTH_SECRET seal and the next save re-seals", () => {
  const auth = { BETTER_AUTH_SECRET: "a".repeat(32) };
  const both = { CROK_SECRET_KEY: "k".repeat(32), BETTER_AUTH_SECRET: "a".repeat(32) };
  const sealed = sealSecret("smtp-pass", auth);
  assert.equal(openSecret(sealed, both), "smtp-pass");
  assert.equal(needsReseal(sealed, both), true);
  assert.equal(needsReseal(sealed, auth), false);
  const next = resealIfNeeded(sealed, both);
  assert.ok(next && next !== sealed);
  assert.equal(openSecret(next!, { CROK_SECRET_KEY: "k".repeat(32) }), "smtp-pass");
  assert.equal(needsReseal(next!, both), false);
  assert.equal(resealIfNeeded(next!, both), null);
  assert.equal(resealSecret(sealed, both) !== sealed, true);
  assert.throws(() => openSecret(sealed, { CROK_SECRET_KEY: "z".repeat(32) }));
});

test("seal prefers CROK_SECRET_KEY and a short key falls through to BETTER_AUTH_SECRET", () => {
  const both = { CROK_SECRET_KEY: "k".repeat(32), BETTER_AUTH_SECRET: "a".repeat(32) };
  const sealed = sealSecret("smtp-pass", both);
  assert.equal(needsReseal(sealed, both), false);
  assert.equal(openSecret(sealed, { CROK_SECRET_KEY: "k".repeat(32) }), "smtp-pass");
  const viaAuth = sealSecret("smtp-pass", { CROK_SECRET_KEY: "short", BETTER_AUTH_SECRET: "a".repeat(32) });
  assert.equal(openSecret(viaAuth, { BETTER_AUTH_SECRET: "a".repeat(32) }), "smtp-pass");
});
