import assert from "node:assert/strict";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import {
  DEMO_ACCESS,
  DEMO_RECRUIT_SAMPLE,
  DemoDisabledError,
  RateLimiter,
  assertDemoSafe,
  demoBlockedPath,
  demoEmailRefusal,
  demoRefusal,
  outboundAllowed,
} from "./demo-core.ts";
import { assertLiveSideEffect, startDemoGuards } from "./demo.server.ts";
import { withSocketAddress } from "../client-peer.ts";
import { demoMagicLinkPlugin } from "./magic-link-config.ts";
import { readRoutingConfig } from "../mail/cf-routing.ts";

const LOCAL = "postgres://crok_demo:x@127.0.0.1:5432/crok_demo";

test("demo guard: off unless CROK_DEMO_MODE=1", () => {
  assert.equal(demoRefusal({ DATABASE_URL: "postgres://u:p@ep-x.us-east-2.aws.neon.tech/db" }), null);
});

test("demo guard refuses Neon", () => {
  const why = demoRefusal({ CROK_DEMO_MODE: "1", DATABASE_URL: "postgres://u:p@ep-cool-1.us-east-2.aws.neon.tech/neondb?sslmode=require" });
  assert.match(String(why), /Neon/);
  assert.throws(() => assertDemoSafe({ CROK_DEMO_MODE: "1", DATABASE_URL: "postgres://u:p@x.neon.tech/db" }), /Neon/);
  assert.throws(() => startDemoGuards({ CROK_DEMO_MODE: "1", DATABASE_URL: "postgres://u:p@x.neon.tech/db" }), /Neon/);
});

test("demo guard refuses production hosts, public hosts, prod auth URL, missing DB", () => {
  assert.match(String(demoRefusal({ CROK_DEMO_MODE: "1", DATABASE_URL: "postgres://u@10.0.0.5/db", CROK_PROD_DB_HOSTS: "10.0.0.5" })), /production/);
  assert.match(String(demoRefusal({ CROK_DEMO_MODE: "1", DATABASE_URL: "postgres://u@db.example.com/db" })), /not local/);
  assert.match(String(demoRefusal({ CROK_DEMO_MODE: "1", DATABASE_URL: LOCAL, BETTER_AUTH_URL: "https://crok.us.com" })), /production site/);
  assert.match(String(demoRefusal({ CROK_DEMO_MODE: "1" })), /DATABASE_URL/);
});

test("demo guard allows local / private Postgres", () => {
  for (const url of [LOCAL, "postgres://u@localhost/db", "postgresql://u@" + ["192", "168", "15", "240"].join(".") + "/db", "postgres://u@[::1]:5432/db"]) {
    assert.equal(demoRefusal({ CROK_DEMO_MODE: "1", DATABASE_URL: url, BETTER_AUTH_URL: "https://demo.crok.us.com" }), null, url);
  }
});

test("side effects disabled in demo", async () => {
  assert.throws(() => assertLiveSideEffect("Sending mail", { CROK_DEMO_MODE: "1" }), DemoDisabledError);
  assert.doesNotThrow(() => assertLiveSideEffect("Sending mail", {}));
  assert.equal(readRoutingConfig({ CROK_DEMO_MODE: "1", MAIL_CF_API_TOKEN: "t", MAIL_CF_ZONE_ID: "z" }), null);
  assert.ok(readRoutingConfig({ MAIL_CF_API_TOKEN: "t", MAIL_CF_ZONE_ID: "z" }));
  for (const p of ["/api/pid-step", "/api/price-cutover", "/api/ingest", "/api/ups", "/api/gpu-queue", "/api/edgekit-queue", "/api/mail-oauth/microsoft/callback", "/api/knox-sweep"]) {
    assert.ok(demoBlockedPath(p), p);
  }
  assert.ok(!demoBlockedPath("/api/auth/magic-link/verify"));
  assert.ok(!demoBlockedPath("/api/health"));
  assert.ok(outboundAllowed("http://127.0.0.1:3000/x"));
  assert.ok(!outboundAllowed("https://api.cloudflare.com/client/v4/zones"));
  assert.ok(!outboundAllowed("https://" + ["192", "168", "15", "10"].join(".") + ":8006/api2/json"));
  assert.ok(outboundAllowed("https://api.open-meteo.com/v1", ["api.open-meteo.com"]));

  const realFetch = globalThis.fetch;
  try {
    startDemoGuards({ CROK_DEMO_MODE: "1", DATABASE_URL: LOCAL });
    await assert.rejects(() => fetch("https://api.cloudflare.com/client/v4/zones"), DemoDisabledError);
  } finally {
    globalThis.fetch = realFetch;
    (globalThis as { __crokDemoGuards__?: boolean }).__crokDemoGuards__ = false;
  }
});

test("demo visitor role is not owner/admin and has no CROKPIT", () => {
  assert.equal(DEMO_ACCESS.crok, "none");
  assert.ok(!Object.values(DEMO_ACCESS).includes("admin"));
  assert.match(String(demoEmailRefusal("owner@example.com", ["owner@example.com"])), /cannot/);
  assert.match(String(demoEmailRefusal("owner@demo.crok.invalid", [])), /cannot/);
  assert.match(String(demoEmailRefusal("nope", [])), /valid/);
  assert.equal(demoEmailRefusal("visitor@example.com", ["owner@example.com"]), null);
});

test("rate limiter caps per key", () => {
  const r = new RateLimiter(2, 1000);
  assert.ok(r.take("a", 0));
  assert.ok(r.take("a", 1));
  assert.ok(!r.take("a", 2));
  assert.ok(r.take("b", 2));
  assert.ok(r.take("a", 1001));
});

function makeAuth(sent: { email: string; url: string }[], limits?: { perEmail?: RateLimiter; perIp?: RateLimiter }) {
  const db: Record<string, unknown[]> = { user: [], session: [], account: [], verification: [] };
  return betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret-0123",
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    plugins: [
      demoMagicLinkPlugin({
        protectedEmails: ["owner@example.com"],
        send: async (email, url) => {
          sent.push({ email, url });
        },
        ...limits,
      }),
    ],
  });
}

const post = (auth: ReturnType<typeof makeAuth>, email: string, ip = "203.0.113.9") =>
  withSocketAddress(ip, () =>
    auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email }),
      }),
    ),
  );

const verify = (auth: ReturnType<typeof makeAuth>, url: string) =>
  auth.handler(new Request(url, { headers: { origin: "http://localhost:3000" } }));

test("magic link is single-use", async () => {
  const sent: { email: string; url: string }[] = [];
  const auth = makeAuth(sent);
  const res = await post(auth, "visitor@example.com");
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  const first = await verify(auth, sent[0].url);
  assert.match(first.headers.get("set-cookie") ?? "", /session_token=[^;]+/, "first use signs in");
  assert.doesNotMatch(first.headers.get("location") ?? "", /error=/);
  const second = await verify(auth, sent[0].url);
  assert.doesNotMatch(second.headers.get("set-cookie") ?? "", /session_token=[^;]+/, "second use is refused");
  assert.match(second.headers.get("location") ?? "", /error=/);
});

test("magic link is still valid at 29 minutes", async (t) => {
  const sent: { email: string; url: string }[] = [];
  const auth = makeAuth(sent);
  await post(auth, "ontime@example.com");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 29 * 60_000 });
  const res = await verify(auth, sent[0].url);
  t.mock.timers.reset();
  assert.match(res.headers.get("set-cookie") ?? "", /session_token=[^;]+/);
});

test("magic link expires after 30 minutes", async (t) => {
  const sent: { email: string; url: string }[] = [];
  const auth = makeAuth(sent);
  await post(auth, "late@example.com");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 31 * 60_000 });
  const res = await verify(auth, sent[0].url);
  t.mock.timers.reset();
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /session_token=[^;]+/);
  assert.match(res.headers.get("location") ?? "", /error=/);
});

test("magic link refuses owner email and rate-limits per email and IP", async () => {
  const sent: { email: string; url: string }[] = [];
  const auth = makeAuth(sent, { perEmail: new RateLimiter(2, 60_000), perIp: new RateLimiter(3, 60_000) });
  assert.equal((await post(auth, "owner@example.com")).status, 400);
  assert.equal((await post(auth, "a@example.com")).status, 200);
  assert.equal((await post(auth, "a@example.com")).status, 200);
  assert.equal((await post(auth, "a@example.com")).status, 429, "per-email cap");
  assert.equal((await post(auth, "b@example.com", "198.51.100.1")).status, 200);
  assert.equal((await post(auth, "c@example.com", "198.51.100.1")).status, 200);
  assert.equal((await post(auth, "d@example.com", "198.51.100.1")).status, 200);
  assert.equal((await post(auth, "e@example.com", "198.51.100.1")).status, 429, "per-IP cap");
  assert.equal(sent.length, 5);
});

test("spoofed forwarding headers do not reset the magic-link IP limit", async () => {
  const sent: { email: string; url: string }[] = [];
  const auth = makeAuth(sent, { perEmail: new RateLimiter(10, 60_000), perIp: new RateLimiter(1, 60_000) });
  const once = (email: string, headers: Record<string, string>) =>
    withSocketAddress("203.0.113.10", () =>
      auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
          body: JSON.stringify({ email }),
        }),
      ),
    );
  assert.equal((await once("a@example.com", { "x-forwarded-for": "198.51.100.1", "cf-connecting-ip": "198.51.100.2" })).status, 200);
  assert.equal((await once("b@example.com", { "x-forwarded-for": "198.51.100.3", "cf-connecting-ip": ["192", "168", "1", "4"].join(".") })).status, 429);
  const tunnel = (email: string, cf: string) =>
    withSocketAddress("127.0.0.1", () =>
      auth.handler(
        new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:3000",
            "cf-connecting-ip": cf,
            "x-forwarded-for": "203.0.113.10",
            "x-real-ip": "203.0.113.10",
          },
          body: JSON.stringify({ email }),
        }),
      ),
    );
  assert.equal((await tunnel("c@example.com", ["192", "168", "1", "20"].join("."))).status, 200);
  assert.equal((await tunnel("d@example.com", "198.51.100.21")).status, 200);
  assert.equal((await tunnel("e@example.com", ["192", "168", "1", "20"].join("."))).status, 429);
});

test("demo visitors are Hiring Managers with their own fake Recruit sample", () => {
  assert.equal(DEMO_ACCESS.recruit, "edit");
  const stages = new Set(["Applied", "Screen", "Interview", "Offer", "Hired", "Rejected"]);
  const all = DEMO_RECRUIT_SAMPLE.flatMap((j) => j.candidates);
  assert.ok(DEMO_RECRUIT_SAMPLE.length >= 1 && all.length >= 4);
  for (const j of DEMO_RECRUIT_SAMPLE) assert.match(j.title, /\(demo\)$/);
  for (const c of all) {
    assert.match(c.name, /\(demo\)$/);
    assert.match(c.email, /@demo\.crok\.invalid$/);
    assert.ok(stages.has(c.stage), c.stage);
    if (c.stage === "Rejected") assert.ok(c.reason);
  }
  assert.ok(new Set(all.map((c) => c.stage)).size >= 3);
});
