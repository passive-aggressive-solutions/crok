import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { seekerPasswordCsp, seekerPasswordScriptHash, SEEKER_PASSWORD_TOGGLE_SCRIPT } from "./password-toggle.ts";
import {
  SEEKER_COOKIE,
  checkSignup,
  isSeekerSetCookie,
  passwordProblem,
  safeNext,
  sameOriginPost,
  seekerAuthConfig,
  seekerMethodAllowed,
  seekerRoute,
  seekerRouteIsPublic,
  seekerTrustedOrigins,
  stripEmployeeCookies,
  totpCodeOk,
  totpSecretFromUri,
} from "./seeker-core.ts";

test("routes: account pages and only allow-listed auth endpoints", () => {
  assert.deepEqual(seekerRoute("/account/"), { kind: "account_home" });
  assert.deepEqual(seekerRoute("/account/signup"), { kind: "signup" });
  assert.deepEqual(seekerRoute("/account/mfa/verify"), { kind: "mfa_verify" });
  assert.deepEqual(seekerRoute("/account/inbox"), { kind: "inbox" });
  assert.deepEqual(seekerRoute("/account/inbox/42"), { kind: "inbox_item", id: 42 });
  assert.deepEqual(seekerRoute("/api/seeker/auth/verify-email"), { kind: "auth_api", path: "/verify-email" });
  assert.deepEqual(seekerRoute("/api/seeker/auth/reset-password/abcDEF12_-"), { kind: "auth_api", path: "/reset-password/abcDEF12_-" });
  for (const p of ["/api/seeker/auth/sign-up/email", "/api/seeker/auth/list-sessions", "/api/seeker/auth/admin/list-users", "/api/auth/get-session", "/accounts", "/account/../desk"]) {
    assert.equal(seekerRoute(p), null, p);
  }
});

test("methods: sign-out is POST only, auth API is GET only", () => {
  assert.equal(seekerMethodAllowed({ kind: "signout" }, "GET"), false);
  assert.equal(seekerMethodAllowed({ kind: "signout" }, "POST"), true);
  assert.equal(seekerMethodAllowed({ kind: "auth_api", path: "/verify-email" }, "POST"), false);
  assert.equal(seekerMethodAllowed({ kind: "inbox" }, "POST"), false);
  assert.equal(seekerMethodAllowed({ kind: "inbox_item", id: 1 }, "POST"), true);
  assert.equal(seekerMethodAllowed({ kind: "signin" }, "DELETE"), false);
  assert.equal(seekerRouteIsPublic("account_home"), false);
  assert.equal(seekerRouteIsPublic("delete"), false);
  assert.equal(seekerRouteIsPublic("signin"), true);
});

test("safeNext only allows /account paths", () => {
  assert.equal(safeNext("/account/mfa"), "/account/mfa");
  for (const bad of ["//evil.com", "https://evil.com", "/desk", "/account/../desk", "/account?x=1", null]) assert.equal(safeNext(bad), "/account");
});

test("signup checks", () => {
  assert.equal(checkSignup({ name: "Ann", email: "ann@example.com", password: "correct horse battery", confirm: "correct horse battery", consent: "yes" }).ok, true);
  assert.equal(checkSignup({ name: "Ann", email: "nope", password: "correct horse battery", confirm: "correct horse battery", consent: "yes" }).ok, false);
  assert.equal(checkSignup({ name: "Ann", email: "ann@example.com", password: "short", confirm: "short", consent: "yes" }).ok, false);
  assert.equal(checkSignup({ name: "Ann", email: "ann@example.com", password: "correct horse battery", confirm: "correct horse battery", consent: null }).ok, false);
  const mismatch = checkSignup({ name: "Ann", email: "ann@example.com", password: "correct horse battery", confirm: "other horse battery", consent: "yes" });
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.equal(mismatch.error, "Passwords don't match");
  assert.ok(passwordProblem("aaaaaaaaaaaaaa"));
  assert.ok(passwordProblem("annabelle-2026-pw", "annabelle@example.com"));
});

test("employee cookies never reach the seeker pool; only seeker cookies are set back", () => {
  const h = "__Host-grok-auth.session_token=EMP; crok_seeker=S1; __Host-grok-auth.session_data=X; theme=dark";
  assert.equal(stripEmployeeCookies(h), "crok_seeker=S1; theme=dark");
  assert.equal(isSeekerSetCookie(`${SEEKER_COOKIE}=abc; Path=/; HttpOnly; Secure`), true);
  assert.equal(isSeekerSetCookie("crok_seeker_2fa=abc; Path=/"), true);
  assert.equal(isSeekerSetCookie("__Host-grok-auth.session_token=abc; Path=/"), false);
  assert.equal(isSeekerSetCookie("better-auth.session_token=abc"), false);
});

test("origins: careers only, never the employee app", () => {
  const o = seekerTrustedOrigins(["careers.crok.us.com"], "https://careers.crok.us.com/");
  assert.deepEqual(o, ["https://careers.crok.us.com"]);
  assert.equal(sameOriginPost("https://careers.crok.us.com", null, ["careers.crok.us.com"]), true);
  assert.equal(sameOriginPost("https://crok.us.com", null, ["careers.crok.us.com"]), false);
  assert.equal(sameOriginPost(null, null, ["careers.crok.us.com"]), false);
  assert.equal(sameOriginPost("null", "https://careers.crok.us.com/account/signin", ["careers.crok.us.com"]), true);
});

test("config needs its own long secret", () => {
  assert.equal(seekerAuthConfig({}), null);
  assert.equal(seekerAuthConfig({ SEEKER_AUTH_SECRET: "short" }), null);
  assert.ok(seekerAuthConfig({ SEEKER_AUTH_SECRET: "x".repeat(32) }));
  assert.equal(seekerAuthConfig({ SEEKER_AUTH_SECRET: "x".repeat(32), CAREERS_SEEKERS_ENABLED: "false" }), null);
});

test("totp helpers", () => {
  assert.equal(totpCodeOk("123456"), true);
  assert.equal(totpCodeOk("12345a"), false);
  assert.equal(totpSecretFromUri("otpauth://totp/CROK%20Careers:a?secret=JBSWY3DPEHPK3PXP&issuer=CROK"), "JBSW Y3DP EHPK 3PXP");
});

test("migration keeps seekers in their own tables", () => {
  const sql = readFileSync(new URL("../../../migrations/0072_seeker_auth.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
  for (const t of ["seeker_user", "seeker_session", "seeker_account", "seeker_verification", "seeker_mfa", "seeker_consent"]) {
    assert.match(sql, new RegExp(`create table if not exists ${t} `));
  }
  assert.doesNotMatch(sql, /references "user"|references user\b|shop_member/);
});

test("seeker password toggle is one hashed script and does not open script-src", () => {
  const hash = seekerPasswordScriptHash();
  assert.match(hash, /^[A-Za-z0-9+/]+=*$/);
  assert.doesNotMatch(SEEKER_PASSWORD_TOGGLE_SCRIPT, /unsafe-inline|eval\(|document\.write/);
  const base = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
  const next = seekerPasswordCsp(base);
  assert.match(next, new RegExp(`script-src 'sha256-${hash.replaceAll("+", "\\+").replaceAll("/", "\\/")}'`));
  assert.match(next, /style-src 'unsafe-inline'/);
  assert.doesNotMatch(next, /script-src[^;]*unsafe-inline/);
  assert.doesNotMatch(next, /unsafe-eval|\*/);
  const turn = seekerPasswordCsp("default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com");
  assert.match(turn, /script-src 'sha256-/);
  assert.match(turn, /https:\/\/challenges\.cloudflare\.com/);
  assert.doesNotMatch(turn, /script-src[^;]*unsafe-inline/);
});

test("seeker auth instance uses its own secret, tables and cookie", () => {
  const src = readFileSync(new URL("./auth.server.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(src, /BETTER_AUTH_SECRET|genericOAuth|bearer\(|from "\.\.\/auth\/server"/);
  for (const m of ["seeker_user", "seeker_session", "seeker_account", "seeker_verification", "seeker_mfa"]) assert.match(src, new RegExp(`"${m}"`));
  const employee = readFileSync(new URL("../auth/server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(employee, /crok_seeker|seeker_/);
});
