import { test } from "node:test";
import assert from "node:assert/strict";
import { aiBodyContext, needsAiReseal, openAiBody, resealAiIfNeeded, sealAiBody } from "./ai-seal.ts";

const ctx = aiBodyContext("shop-a", "doug", "thread-1");
const auth = { BETTER_AUTH_SECRET: "a".repeat(32) };
const both = { CROK_SECRET_KEY: "k".repeat(32), BETTER_AUTH_SECRET: "a".repeat(32) };

test("a later CROK_SECRET_KEY opens a BETTER_AUTH_SECRET body and reseal moves it to the primary key", () => {
  const sealed = sealAiBody("payroll secret", ctx, auth);
  assert.equal(sealed.includes("payroll secret"), false);
  assert.equal(openAiBody(sealed, ctx, both), "payroll secret");
  assert.equal(needsAiReseal(sealed, ctx, both), true);
  assert.equal(needsAiReseal(sealed, ctx, auth), false);
  const next = resealAiIfNeeded(sealed, ctx, both);
  assert.ok(next && next !== sealed);
  assert.equal(openAiBody(next!, ctx, { CROK_SECRET_KEY: "k".repeat(32) }), "payroll secret");
  assert.equal(needsAiReseal(next!, ctx, both), false);
  assert.equal(resealAiIfNeeded(next!, ctx, both), null);
  assert.throws(() => openAiBody(sealed, ctx, { CROK_SECRET_KEY: "z".repeat(32) }));
});

test("associated data still refuses a body opened in another context", () => {
  const sealed = sealAiBody("payroll secret", ctx, auth);
  const other = aiBodyContext("shop-a", "ada", "thread-1");
  assert.throws(() => openAiBody(sealed, other, both));
  assert.equal(needsAiReseal(sealed, other, both), false);
  assert.equal(resealAiIfNeeded(sealed, other, both), null);
  assert.throws(() => openAiBody(sealed, aiBodyContext("shop-b", "doug", "thread-1"), both));
});

test("a new seal uses CROK_SECRET_KEY, and equal or short keys do not invent a fallback", () => {
  const sealed = sealAiBody("payroll secret", ctx, both);
  assert.equal(needsAiReseal(sealed, ctx, both), false);
  assert.equal(openAiBody(sealed, ctx, { CROK_SECRET_KEY: "k".repeat(32) }), "payroll secret");
  const same = { CROK_SECRET_KEY: "a".repeat(32), BETTER_AUTH_SECRET: "a".repeat(32) };
  const legacy = sealAiBody("payroll secret", ctx, auth);
  assert.equal(openAiBody(legacy, ctx, same), "payroll secret");
  assert.equal(needsAiReseal(legacy, ctx, same), false);
  const viaAuth = sealAiBody("payroll secret", ctx, { CROK_SECRET_KEY: "short", BETTER_AUTH_SECRET: "a".repeat(32) });
  assert.equal(openAiBody(viaAuth, ctx, auth), "payroll secret");
  assert.equal(needsAiReseal(viaAuth, ctx, { CROK_SECRET_KEY: "short", BETTER_AUTH_SECRET: "a".repeat(32) }), false);
  assert.throws(() => sealAiBody("x", ctx, {}));
  assert.throws(() => openAiBody(legacy, ctx, {}));
});
