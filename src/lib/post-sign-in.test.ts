import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mfaHref, mfaHrefFor, postSignInDestination, safeReturnPath, signInHref, signInHrefFor, SIGNED_IN_HOME } from "./post-sign-in.ts";

describe("safeReturnPath", () => {
  it("keeps a same-origin path, including a query and a hash", () => {
    assert.equal(safeReturnPath("/estimates"), "/estimates");
    assert.equal(safeReturnPath("/me/inbox?folder=1"), "/me/inbox?folder=1");
    assert.equal(safeReturnPath("/field#jobs"), "/field#jobs");
    assert.equal(safeReturnPath("  /reports  "), "/reports");
  });

  it("drops the old desk, sign-in, and authenticator so they cannot loop", () => {
    for (const bad of ["/", "/login", "/mfa", "/auth/popup", "/login/", "/mfa/"]) {
      assert.equal(safeReturnPath(bad), null, bad);
    }
  });

  it("rejects off-site and protocol-relative values", () => {
    for (const bad of [
      null,
      "",
      "   ",
      "https://evil.example/me",
      "//evil.example/me",
      "javascript:alert(1)",
      "/\\evil.example",
      "/%5Cevil.example",
      "http://crok.us.com/me",
      "/me\nSet-Cookie:x",
    ]) {
      assert.equal(safeReturnPath(bad), null, String(bad));
    }
  });

  it("decodes once and still rejects a hidden off-site path", () => {
    assert.equal(safeReturnPath("%2Festimates"), "/estimates");
    assert.equal(safeReturnPath("%2F%2Fevil.example"), null);
    assert.equal(safeReturnPath("%252F%252Fevil.example"), null);
  });
});

describe("postSignInDestination", () => {
  it("sends a signed-in person with no return path to /me", () => {
    assert.equal(SIGNED_IN_HOME, "/me");
    assert.equal(postSignInDestination(""), "/me");
    assert.equal(postSignInDestination("?"), "/me");
    assert.equal(postSignInDestination("?next=/"), "/me");
    assert.equal(postSignInDestination("?next=https://evil.example"), "/me");
  });

  it("honors next, then return-to, ahead of /me", () => {
    assert.equal(postSignInDestination("?next=/estimates"), "/estimates");
    assert.equal(postSignInDestination("?return-to=/time"), "/time");
    assert.equal(postSignInDestination("?return_to=/expense"), "/expense");
    assert.equal(postSignInDestination("?returnTo=/labor"), "/labor");
    assert.equal(postSignInDestination("?next=/crm&return-to=/time"), "/crm");
    assert.equal(postSignInDestination("next=%2Fpurchasing"), "/purchasing");
  });

  it("skips an unsafe next and uses the next safe key", () => {
    assert.equal(postSignInDestination("?next=//evil.example&return-to=/reports"), "/reports");
  });
});

describe("sign-in links keep the return path", () => {
  it("plain sign-in goes to /login and /mfa", () => {
    assert.equal(signInHref(""), "/login");
    assert.equal(mfaHref(""), "/mfa");
  });

  it("a return path is carried as next", () => {
    assert.equal(signInHref("?next=/estimates"), "/login?next=%2Festimates");
    assert.equal(mfaHref("?return-to=/field"), "/mfa?next=%2Ffield");
  });

  it("a protected page comes back after sign-in, ahead of /me", () => {
    assert.equal(signInHrefFor("/estimates", ""), "/login?next=%2Festimates");
    assert.equal(mfaHrefFor("/field", "?tab=jobs"), "/mfa?next=%2Ffield%3Ftab%3Djobs");
    assert.equal(signInHrefFor("/me", ""), "/login");
    assert.equal(mfaHrefFor("/me", ""), "/mfa");
    assert.equal(signInHrefFor("/", "?next=/reports"), "/login");
  });
});

describe("the home route redirects signed-in visitors", () => {
  const home = readFileSync(new URL("../routes/index.tsx", import.meta.url), "utf8");
  const login = readFileSync(new URL("../routes/login.tsx", import.meta.url), "utf8");
  const mfa = readFileSync(new URL("../routes/mfa.tsx", import.meta.url), "utf8");

  it("answers / with a 302 when a session is present, and renders the landing otherwise", () => {
    assert.match(home, /context\.sessionUser/);
    assert.match(home, /statusCode:\s*302/);
    assert.match(home, /postSignInDestination/);
    assert.match(home, /CrokXLanding/);
    assert.doesNotMatch(home, /ShopHome|desk-stage|crok-pot|space\.mp4/);
  });

  it("login and the authenticator use the same destination", () => {
    assert.match(login, /postSignInDestination/);
    assert.match(login, /mfaHref/);
    assert.match(mfa, /postSignInDestination/);
    assert.doesNotMatch(login, /callbackURL:\s*"\/"/);
    assert.doesNotMatch(mfa, /window\.location\.href = "\/me"/);
  });
});
