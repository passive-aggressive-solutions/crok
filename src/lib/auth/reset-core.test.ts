import { test } from "node:test";
import assert from "node:assert/strict";
import { hashEmail, hashToken, linkBase, looksLikeToken, newToken, passwordProblem, resetFlagOn } from "./reset-core.ts";

test("flag is off by default", () => {
  assert.equal(resetFlagOn({}), false);
  assert.equal(resetFlagOn({ CROK_PASSWORD_RESET: "0" }), false);
  assert.equal(resetFlagOn({ CROK_PASSWORD_RESET: "1" }), true);
});
test("tokens are random, well-formed and stored hashed", () => {
  const a = newToken(), b = newToken();
  assert.notEqual(a, b);
  assert.ok(looksLikeToken(a));
  assert.ok(!hashToken(a).includes(a));
  assert.equal(hashToken(a).length, 64);
  assert.ok(!looksLikeToken("short"));
  assert.ok(!looksLikeToken("x".repeat(43) + "'"));
});
test("email hash is case-insensitive", () => assert.equal(hashEmail(" A@B.co "), hashEmail("a@b.co")));
test("password policy", () => {
  assert.ok(passwordProblem("short"));
  assert.ok(passwordProblem("aaaaaaaaaaaaaaa"));
  assert.ok(passwordProblem("owner-sample-2026!", "owner@example.com"));
  assert.equal(passwordProblem("correct horse battery"), null);
});
test("links never trust an unknown Host", () => {
  assert.equal(linkBase({}, "https://evil.example", ["https://crok.us.com"]), null);
  assert.equal(linkBase({}, "https://crok.us.com", ["https://crok.us.com"]), "https://crok.us.com");
  assert.equal(linkBase({ CROK_PUBLIC_URL: "https://crok.example/" }, "https://evil.example", []), "https://crok.example");
});
