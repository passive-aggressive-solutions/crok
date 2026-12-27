import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { samplePlan, sampleSkipReason } from "./seed-sample-core.mjs";

test("sample seed skips a database that already has people", () => {
  assert.match(sampleSkipReason({ foreignUsers: 2 }), /already has accounts/);
  assert.match(sampleSkipReason({ sampleUsers: 1 }), /already loaded/);
  assert.match(sampleSkipReason({ demoMode: true, foreignUsers: 0 }), /demo mode/);
  assert.equal(sampleSkipReason({ foreignUsers: 0, sampleUsers: 0 }), null);
});

test("sample seed adopts one unseated owner and loads onto a lone owner", () => {
  assert.equal(samplePlan({ sampleUsers: 4, realOwnerCount: 1, ownerSeated: false }).action, "adopt");
  assert.equal(samplePlan({ sampleUsers: 4, realOwnerCount: 1, ownerSeated: true }).action, "skip");
  assert.equal(samplePlan({ foreignUsers: 1, sampleUsers: 0, realOwnerCount: 1 }).action, "load-for-owner");
  assert.equal(samplePlan({ foreignUsers: 3, sampleUsers: 0, realOwnerCount: 1 }).action, "skip");
  assert.equal(samplePlan({ sampleUsers: 4, realOwnerCount: 2, ownerSeated: false }).action, "skip");
  assert.equal(samplePlan({ demoMode: true, sampleUsers: 0, realOwnerCount: 1 }).action, "skip");
});

test("sample seed does not delete and does not store a password", () => {
  const src = readFileSync(new URL("./seed-sample.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\b(drop|truncate|delete\s+from)\b/i);
  assert.doesNotMatch(src, /scrypt|BETTER_AUTH_SECRET|"password"|password_hash/i);
  assert.doesNotMatch(src, /insert into ["']?account["']?\s*\(/i);
  assert.match(src, /applySampleEstimateDefaults/);
  assert.match(src, /sampleSkipReason/);
  assert.match(src, /samplePlan/);
  assert.match(src, /recruit_careers_site/);
  assert.match(src, /chat_messages/);
  assert.match(src, /time_segments/);
  assert.match(src, /pgClientOptions/);
});

test("sample purchase orders record a project manager approval", () => {
  const src = readFileSync(new URL("./seed-sample.mjs", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("async function ensureRequest"), src.indexOf("async function ensureMaterial"));
  assert.match(fn, /approved_by/);
  assert.match(fn, /approved_at/);
  assert.match(fn, /'sample-pm'/);
  assert.doesNotMatch(fn, /values \(\$1, 'ordered'[^)]*\) returning id/);
});
