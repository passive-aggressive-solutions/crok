import assert from "node:assert/strict";
import { test } from "node:test";
import { legacyOAuthCallbackRequest } from "./oauth-callback-path.ts";

test("legacy broker callback is rewritten onto the social callback path", () => {
  const request = new Request("https://estimate.example.test/api/auth/oauth2/callback/grok-google?code=1&state=2");
  const next = legacyOAuthCallbackRequest(request);
  const url = new URL(next.url);
  assert.equal(url.pathname, "/api/auth/callback/grok-google");
  assert.equal(url.searchParams.get("code"), "1");
  assert.equal(url.searchParams.get("state"), "2");
  assert.equal(next.method, "GET");
});

test("other auth paths are left alone", () => {
  const request = new Request("https://estimate.example.test/api/auth/callback/grok-google");
  assert.equal(legacyOAuthCallbackRequest(request), request);
  const odd = new Request("https://estimate.example.test/api/auth/oauth2/callback/grok-google/extra");
  assert.equal(legacyOAuthCallbackRequest(odd), odd);
});
