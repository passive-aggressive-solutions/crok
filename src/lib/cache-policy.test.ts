import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IMMUTABLE_ASSET, PRIVATE_NO_STORE, PUBLIC_LISTING_CACHE, cacheControlFor } from "./cache-policy.ts";

const none = { cookie: null, setCookie: null, existing: null };

describe("cache policy", () => {
  it("caches the signed-out marketing page for Cloudflare", () => {
    assert.equal(cacheControlFor({ method: "GET", path: "/", ...none }), PUBLIC_LISTING_CACHE);
    assert.equal(PUBLIC_LISTING_CACHE, "public, s-maxage=300, stale-while-revalidate=600");
  });
  it("sends private/no-store on authenticated routes", () => {
    const cookie = "__Host-grok-auth.session_token=abc";
    for (const path of ["/", "/diagnostics", "/jobs", "/api/cron", "/login"]) {
      assert.equal(cacheControlFor({ method: "GET", path, cookie, setCookie: null, existing: "public, max-age=300" }), PRIVATE_NO_STORE, path);
    }
    assert.equal(cacheControlFor({ method: "GET", path: "/jobs", cookie: "crok_seeker=1", setCookie: null, existing: null }), PRIVATE_NO_STORE);
  });
  it("never caches a response that sets a cookie", () => {
    assert.equal(
      cacheControlFor({ method: "GET", path: "/", cookie: null, setCookie: "better-auth.session_token=x; Path=/", existing: null }),
      PRIVATE_NO_STORE,
    );
    assert.equal(
      cacheControlFor({ method: "GET", path: "/assets/app.js", cookie: null, setCookie: "x=1", existing: null }),
      PRIVATE_NO_STORE,
    );
  });
  it("caches hashed assets as immutable, including when a session cookie is present", () => {
    assert.equal(cacheControlFor({ method: "GET", path: "/assets/index-abc123.js", cookie: "__Host-grok-auth.session_token=abc", setCookie: null, existing: null }), IMMUTABLE_ASSET);
    assert.equal(cacheControlFor({ method: "GET", path: "/assets/app.css", ...none }), IMMUTABLE_ASSET);
  });
  it("leaves a public careers listing header alone and upgrades a bare no-store", () => {
    assert.equal(cacheControlFor({ method: "GET", path: "/jobs", ...none, existing: PUBLIC_LISTING_CACHE }), null);
    assert.equal(cacheControlFor({ method: "GET", path: "/confirm", ...none, existing: "no-store" }), PRIVATE_NO_STORE);
    assert.equal(cacheControlFor({ method: "POST", path: "/jobs", ...none, existing: null }), PRIVATE_NO_STORE);
  });
});
