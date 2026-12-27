import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCandidates, emailInDomain, mfaState, normalizeDomain, pickRemovals } from "./remove-people-core.ts";

const users = [
  { id: "u1", email: "full@example.com", name: "Full", enabled: true },
  { id: "u2", email: "half@Example.com", name: "Half", enabled: false },
  { id: "u3", email: "never@example.com", name: "Never", enabled: null },
  { id: "u4", email: "x@notexample.com", name: "Other", enabled: null },
  { id: "u5", email: "boss@example.com", name: "Owner", enabled: null },
];
const employees = [
  { id: 1, user_id: "u2", email: "half@example.com", name: "Half", role: "estimator", active: true },
  { id: 2, user_id: null, email: "nolog@example.com", name: "No Login", role: "field", active: true },
  { id: 3, user_id: null, email: "never@example.com", name: "Never", role: "admin", active: true },
];
const owner = (e: string) => e === "boss@example.com";
const list = () => buildCandidates("example.com", users, employees, owner);

test("MFA states", () => {
  assert.equal(mfaState(true), "FULL");
  assert.equal(mfaState(false), "half");
  assert.equal(mfaState(null), "never started");
  assert.equal(mfaState(undefined), "never started");
});

test("domain filter: default, normalised, exact match only", () => {
  assert.equal(normalizeDomain(""), "example.com");
  assert.equal(normalizeDomain(" @Example.com "), "example.com");
  assert.throws(() => normalizeDomain("%"));
  assert.throws(() => normalizeDomain("a' or 1=1"));
  assert.ok(emailInDomain("A@EXAMPLE.COM", "example.com"));
  assert.ok(!emailInDomain("a@notexample.com", "example.com"));
  assert.ok(!emailInDomain("a@example.com.evil", "example.com"));
});

test("dry run lists logins plus employee rows with no user_id; FULL and owner are kept", () => {
  const l = list();
  assert.deepEqual(l.map((c) => c.email), ["boss@example.com", "full@example.com", "half@Example.com", "never@example.com", "nolog@example.com"]);
  const by = Object.fromEntries(l.map((c) => [c.email.toLowerCase(), c]));
  assert.equal(by["full@example.com"].selectable, false);
  assert.equal(by["boss@example.com"].selectable, false);
  assert.equal(by["half@example.com"].mfa, "half");
  assert.equal(by["half@example.com"].role, "estimator");
  assert.equal(by["never@example.com"].role, "admin"); // matched by email when user_id is empty
  assert.equal(by["nolog@example.com"].userId, null);
  assert.equal(by["nolog@example.com"].selectable, true);
});

test("server pick refuses FULL, unknown keys and empty picks", () => {
  const l = list();
  assert.throws(() => pickRemovals(l, ["u:u1"]), /kept/);
  assert.throws(() => pickRemovals(l, ["u:u5"]), /kept/);
  assert.throws(() => pickRemovals(l, ["u:ghost"]), /changed/);
  assert.throws(() => pickRemovals(l, []), /at least one/);
  assert.deepEqual(pickRemovals(l, ["u:u2", "e:2", "u:u2"]).map((c) => c.key), ["u:u2", "e:2"]);
});

test("server: remove-people is owner only and keeps user/employee rows; MFA list is read-only", () => {
  const src = readFileSync(new URL("./remove-people.ts", import.meta.url), "utf8");
  assert.match(src, /crokpitMiddleware/);
  assert.equal((src.match(/await assertOwner\(sql, context\.userId\)/g) ?? []).length, 2);
  assert.doesNotMatch(src, /delete from "?user"?\b(?!_)/i);
  assert.doesNotMatch(src, /delete from employees/i);
  const mfa = readFileSync(new URL("./mfa.ts", import.meta.url), "utf8");
  const list = mfa.slice(mfa.indexOf("export const listMfaPeople"), mfa.indexOf("export const resetMfa"));
  assert.doesNotMatch(list, /\b(update|delete|insert)\s+(from\s+|into\s+)?[a-z_"]+/i);
});
