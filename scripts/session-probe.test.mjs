import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifySessionError,
  createGetSessionFetch,
  isGetSessionUrl,
  sessionHttpKind,
  sessionRetryDelayMs,
} from "../src/lib/auth/session-probe.ts";

test("only an explicit 401 or a 2xx is a session answer", () => {
  assert.equal(sessionHttpKind(200), "ok");
  assert.equal(sessionHttpKind(204), "ok");
  assert.equal(sessionHttpKind(401), "unauthenticated");
  assert.equal(sessionHttpKind(429), "unknown");
  assert.equal(sessionHttpKind(500), "unknown");
  assert.equal(sessionHttpKind(503), "unknown");
  assert.equal(classifySessionError(null), "none");
  assert.equal(classifySessionError({ status: 401 }), "unauthenticated");
  assert.equal(classifySessionError({ status: 429, message: "Too many requests" }), "unknown");
  assert.equal(classifySessionError({ status: 502 }), "unknown");
  assert.equal(classifySessionError(new TypeError("Failed to fetch")), "unknown");
  assert.equal(isGetSessionUrl("/api/auth/get-session"), true);
  assert.equal(isGetSessionUrl("https://crok.example/api/auth/get-session?disableCookieCache=1"), true);
  assert.equal(isGetSessionUrl("/api/auth/sign-in/email"), false);
});

test("retry waits out Retry-After and adds jitter", () => {
  const quiet = sessionRetryDelayMs(0, null, 0);
  const jittered = sessionRetryDelayMs(0, null, 1);
  assert.equal(quiet, 200);
  assert.equal(jittered, 450);
  assert.equal(sessionRetryDelayMs(1, 8, 0), 8000);
  assert.ok(sessionRetryDelayMs(10, 120, 1) <= 15_000);
});

test("concurrent get-session calls share one request and retry a 429", async () => {
  const calls = [];
  const sleeps = [];
  let n = 0;
  const base = async (url) => {
    n += 1;
    calls.push(String(url));
    if (n === 1) {
      return new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: { "x-retry-after": "8", "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ user: { id: "ada" }, session: { id: "s" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const fetchSession = createGetSessionFetch(base, {
    attempts: 3,
    random: () => 0,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  const [a, b, c] = await Promise.all([
    fetchSession("/api/auth/get-session"),
    fetchSession("/api/auth/get-session"),
    fetchSession("/api/auth/get-session"),
  ]);
  assert.equal(calls.length, 2, "one 429 and one shared retry, not one request per caller");
  assert.deepEqual(sleeps, [8000]);
  for (const res of [a, b, c]) {
    assert.equal(res.status, 200);
    assert.equal((await res.json()).user.id, "ada");
  }
});

test("a 401 is returned immediately and sign-in is not deduped or retried", async () => {
  let n = 0;
  const base = async (url) => {
    n += 1;
    const path = String(url);
    if (path.includes("sign-in")) return new Response("no", { status: 401 });
    return new Response("signed out", { status: 401 });
  };
  const fetchSession = createGetSessionFetch(base, {
    attempts: 4,
    sleep: async () => {
      throw new Error("should not retry");
    },
  });
  const session = await fetchSession("/api/auth/get-session");
  const signIn = await fetchSession("/api/auth/sign-in/email", { method: "POST" });
  await fetchSession("/api/auth/sign-in/email", { method: "POST" });
  assert.equal(session.status, 401);
  assert.equal(signIn.status, 401);
  assert.equal(n, 3);
});

test("a network error is retried", async () => {
  let n = 0;
  const base = async () => {
    n += 1;
    if (n < 3) throw new TypeError("Failed to fetch");
    return new Response("null", { status: 200 });
  };
  const fetchSession = createGetSessionFetch(base, {
    attempts: 4,
    random: () => 0,
    sleep: async () => {},
  });
  const res = await fetchSession("https://crok.example/api/auth/get-session");
  assert.equal(res.status, 200);
  assert.equal(n, 3);
});
