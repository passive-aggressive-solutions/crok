import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { authorizeRoute, bearerMatches, bearerValue, deniedResponse } from "./route-guards.ts";

const TOKEN = "device-token-123";
const CRON = "cron-secret-456";
const deviceTokenOk = (h: string | null) => bearerValue(h) === TOKEN;
const req = (authorization?: string) =>
  new Request("https://crok.us.com/api/x", {
    headers: authorization ? { authorization } : {},
  });
const signedOut = async (): Promise<string | null> => null;
const signedIn = (id: string) => async (): Promise<string | null> => id;

describe("bearerMatches", () => {
  it("matches the exact secret only", () => {
    assert.equal(bearerMatches(`Bearer ${CRON}`, CRON), true);
    assert.equal(bearerMatches(`bearer ${CRON}`, CRON), true);
    assert.equal(bearerMatches(`Bearer ${CRON}x`, CRON), false);
    assert.equal(bearerMatches(CRON, CRON), false, "bare value without Bearer is not accepted");
    assert.equal(bearerMatches(null, CRON), false);
  });

  it("never matches when the secret is unset or blank", () => {
    assert.equal(bearerMatches("Bearer ", undefined), false);
    assert.equal(bearerMatches("Bearer anything", undefined), false);
    assert.equal(bearerMatches("Bearer anything", ""), false);
    assert.equal(bearerMatches("Bearer  ", "  "), false);
  });
});

describe("authorizeRoute: health (device token or session)", () => {
  const opts = (session = signedOut) => ({ deviceTokenOk, sessionUserId: session });

  it("401 with no credentials", async () => {
    assert.deepEqual(await authorizeRoute(req(), opts()), { ok: false, status: 401 });
  });

  it("401 with a wrong token", async () => {
    assert.deepEqual(await authorizeRoute(req("Bearer nope"), opts()), { ok: false, status: 401 });
  });

  it("ok with the device token", async () => {
    assert.deepEqual(await authorizeRoute(req(`Bearer ${TOKEN}`), opts()), {
      ok: true,
      via: "device",
    });
  });

  it("ok with a signed-in session", async () => {
    assert.deepEqual(await authorizeRoute(req(), opts(signedIn("u1"))), {
      ok: true,
      via: "session",
      userId: "u1",
    });
  });

  it("treats a session lookup error as signed out", async () => {
    const boom = async (): Promise<string | null> => {
      throw new Error("db down");
    };
    assert.deepEqual(await authorizeRoute(req(), opts(boom)), { ok: false, status: 401 });
  });
});

describe("authorizeRoute: price-cutover (cron secret or approver session)", () => {
  const approvers = new Set(["owner-1"]);
  const opts = (cronSecret: string | undefined, session = signedOut) => ({
    cronSecret,
    sessionUserId: session,
    sessionAllowed: async (id: string) => approvers.has(id),
  });

  it("401 for an anonymous GET", async () => {
    assert.deepEqual(await authorizeRoute(req(), opts(CRON)), { ok: false, status: 401 });
  });

  it("ok for the cron bearer secret", async () => {
    assert.deepEqual(await authorizeRoute(req(`Bearer ${CRON}`), opts(CRON)), {
      ok: true,
      via: "cron",
    });
  });

  it("401 for the cron header when CRON_SECRET is not set", async () => {
    assert.deepEqual(await authorizeRoute(req("Bearer "), opts(undefined)), {
      ok: false,
      status: 401,
    });
    assert.deepEqual(await authorizeRoute(req(`Bearer ${CRON}`), opts(undefined)), {
      ok: false,
      status: 401,
    });
  });

  it("the device token does not unlock the cron route", async () => {
    assert.deepEqual(await authorizeRoute(req(`Bearer ${TOKEN}`), opts(CRON)), {
      ok: false,
      status: 401,
    });
  });

  it("ok for an approver session, 403 for other signed-in users", async () => {
    assert.deepEqual(await authorizeRoute(req(), opts(CRON, signedIn("owner-1"))), {
      ok: true,
      via: "session",
      userId: "owner-1",
    });
    assert.deepEqual(await authorizeRoute(req(), opts(CRON, signedIn("estimator-9"))), {
      ok: false,
      status: 403,
    });
  });
});

describe("authorizeRoute: session only", () => {
  it("401 signed out, even with the device token", async () => {
    const opts = { sessionUserId: signedOut };
    assert.deepEqual(await authorizeRoute(req(), opts), { ok: false, status: 401 });
    assert.deepEqual(await authorizeRoute(req(`Bearer ${TOKEN}`), opts), {
      ok: false,
      status: 401,
    });
  });

  it("ok signed in", async () => {
    assert.deepEqual(await authorizeRoute(req(), { sessionUserId: signedIn("u2") }), {
      ok: true,
      via: "session",
      userId: "u2",
    });
  });
});

describe("deniedResponse", () => {
  it("returns 401/403 JSON with no-store and no hints", async () => {
    const r401 = deniedResponse(401);
    assert.equal(r401.status, 401);
    assert.equal(r401.headers.get("cache-control"), "no-store");
    assert.deepEqual(await r401.json(), { error: "unauthorized" });
    const r403 = deniedResponse(403);
    assert.equal(r403.status, 403);
    assert.deepEqual(await r403.json(), { error: "forbidden" });
  });
});

describe("every /api route checks auth", () => {
  // CROK rule: nothing answers without authentication. Each raw API route must
  // call one of the existing guards. Better Auth's own handler (auth/$.ts) is
  // the sign-in endpoint itself.
  const apiDir = join(import.meta.dirname, "..", "routes", "api");
  const GUARDS = ["authorizeRoute(", "authorizeModuleApi(", "ingestTokenOk(", "agentTokenOk(", "requireUserId(", "authMiddleware", "forgejoWebhookOk(", "acceptRunnerFeed("];
  const EXEMPT = new Set(["auth/$.ts"]);
  const files: string[] = [];
  const walk = (dir: string, rel = "") => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) files.push(r);
    }
  };
  walk(apiDir);

  it("finds the API routes", () => {
    assert.ok(files.includes("health.ts"));
    assert.ok(files.includes("price-cutover.ts"));
    assert.ok(files.includes("knox-sweep.ts"));
  });

  for (const f of files) {
    if (EXEMPT.has(f)) continue;
    it(`${f} calls an auth guard`, () => {
      const src = readFileSync(join(apiDir, f), "utf8");
      assert.ok(
        GUARDS.some((g) => src.includes(g)),
        `${f} has no auth guard (expected one of ${GUARDS.join(", ")})`,
      );
    });
  }
});
