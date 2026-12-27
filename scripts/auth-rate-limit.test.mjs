import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AUTH_RATE_LIMIT_RULES } from "../src/lib/auth/rate-limit.ts";

test("get-session is exempt and credential paths stay strict", () => {
  assert.equal(AUTH_RATE_LIMIT_RULES["/get-session"], false);
  assert.deepEqual(AUTH_RATE_LIMIT_RULES["/sign-in/*"], { window: 10, max: 3 });
  assert.deepEqual(AUTH_RATE_LIMIT_RULES["/sign-up/*"], { window: 10, max: 3 });
  assert.equal(AUTH_RATE_LIMIT_RULES["/request-password-reset"].max, 3);
  assert.equal(AUTH_RATE_LIMIT_RULES["/forget-password"].window, 60);
  assert.equal(AUTH_RATE_LIMIT_RULES["/two-factor/*"].max, 3);
  assert.equal(AUTH_RATE_LIMIT_RULES["/change-password"].max, 3);
});

test("employee and seeker auth both install those rules", () => {
  const employee = readFileSync(new URL("../src/lib/auth/server.ts", import.meta.url), "utf8");
  const seeker = readFileSync(new URL("../src/lib/seeker/auth.server.ts", import.meta.url), "utf8");
  assert.match(employee, /rateLimit:\s*authRateLimit/);
  assert.match(seeker, /customRules:\s*AUTH_RATE_LIMIT_RULES/);
  assert.match(seeker, /window:\s*60,\s*max:\s*30/);
});
