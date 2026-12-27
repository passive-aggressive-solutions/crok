import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  MsAuthError,
  MsTokenProvider,
  authorizeUrl,
  exchangeCode,
  mapTokenError,
  newPkce,
  signState,
  tenantAllowed,
  verifyState,
  type MsAppConfig,
  type MsTokens,
} from "./ms-oauth.server.ts";
import { GraphAdapter, GraphError } from "./adapters/graph.ts";
import { ensureMailTables, normalizeSettings, savePending, takePending, type Query, type Sealer } from "./settings-core.ts";
import { applyMailTables } from "./apply-mail-tables.ts";
import { openSecret, sealSecret } from "./vault.server.ts";
import { replyDraft } from "./compose.ts";

const KEY = randomBytes(32).toString("base64");
const OTHER_KEY = randomBytes(32).toString("base64");
const sealer: Sealer = { seal: (p, c) => sealSecret(p, KEY, c), open: (s, c) => openSecret(s, KEY, c) };
const TID = "11111111-2222-3333-4444-555555555555";
const app: MsAppConfig = { tenantId: TID, clientId: "cid", clientSecret: "shh", redirectUri: "https://crok.example/api/mail-oauth/microsoft/callback" };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const idToken = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;

describe("state", () => {
  const now = 1_000_000;
  const good = { u: "u1", s: "shopA", n: "nonce", exp: now + 60_000, p: "microsoft" as const };
  it("round-trips for the same user and company", () => {
    assert.equal(verifyState(signState(good, KEY), KEY, { userId: "u1", shopId: "shopA" }, now).n, "nonce");
  });
  it("rejects a tampered payload", () => {
    const [, mac] = signState(good, KEY).split(".");
    const forged = Buffer.from(JSON.stringify({ ...good, u: "attacker" })).toString("base64url");
    assert.throws(() => verifyState(`${forged}.${mac}`, KEY, { userId: "attacker", shopId: "shopA" }, now), MsAuthError);
  });
  it("rejects a tampered signature, another key, garbage", () => {
    const st = signState(good, KEY);
    assert.throws(() => verifyState(st.slice(0, -2) + "AA", KEY, { userId: "u1", shopId: "shopA" }, now), /not valid/);
    assert.throws(() => verifyState(signState(good, OTHER_KEY), KEY, { userId: "u1", shopId: "shopA" }, now), /not valid/);
    assert.throws(() => verifyState("nope", KEY, { userId: "u1", shopId: "shopA" }, now), /not valid/);
  });
  it("rejects expiry, another user, another company", () => {
    const st = signState(good, KEY);
    assert.throws(() => verifyState(st, KEY, { userId: "u1", shopId: "shopA" }, now + 120_000), /expired/);
    assert.throws(() => verifyState(st, KEY, { userId: "u2", shopId: "shopA" }, now), /different CROK user/);
    assert.throws(() => verifyState(st, KEY, { userId: "u1", shopId: "shopB" }, now), /different CROK user or company/);
  });
});

describe("authorize + PKCE", () => {
  it("builds an S256 code-flow URL with tenant, scopes and no verifier", () => {
    const { verifier, challenge } = newPkce();
    const u = new URL(authorizeUrl(app, { state: "st", challenge, domainHint: "acme.com" }));
    assert.equal(u.pathname, `/${TID}/oauth2/v2.0/authorize`);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.get("response_type"), "code");
    assert.match(u.searchParams.get("scope") ?? "", /offline_access .*Mail\.ReadWrite Mail\.Send/);
    assert.ok(!u.toString().includes(verifier));
  });
  it("accepts 'organizations' as tenant", () => {
    const n = normalizeSettings({ mode: "microsoft365", config: { tenantId: "organizations", clientId: "11111111-2222-3333-4444-555555555555", domain: "acme.com", api: "graph" } }, "crok.us.com");
    assert.equal(n.mode === "microsoft365" && n.config.tenantId, "organizations");
  });
});

describe("tenant isolation", () => {
  it("pins the tenant when a GUID is configured", () => {
    assert.equal(tenantAllowed(TID, TID), true);
    assert.equal(tenantAllowed(TID, "99999999-2222-3333-4444-555555555555"), false);
    assert.equal(tenantAllowed("organizations", "99999999-2222-3333-4444-555555555555"), true);
    assert.equal(tenantAllowed("organizations", ""), false);
  });
  it("pending PKCE verifiers are one-time and bound to user + company", async () => {
    const db = new PGlite();
    const q: Query = async (t, p) => (await db.query(t, p as unknown[])).rows as never;
    await applyMailTables((sql) => db.exec(sql));
    await ensureMailTables(q);
    const exp = Date.now() + 60_000;
    await savePending(q, sealer, { nonce: "n1", shopId: "shopA", userId: "u1", provider: "microsoft", verifier: "verifier-one", expiresAt: exp });
    const raw = await q<{ verifier: string }>(`select verifier from mail_oauth_pending`, []);
    assert.ok(!raw[0].verifier.includes("verifier-one"), "verifier stored sealed");
    assert.equal(await takePending(q, sealer, { nonce: "n1", shopId: "shopB", userId: "u1", provider: "microsoft" }), null);
    assert.equal(await takePending(q, sealer, { nonce: "n1", shopId: "shopA", userId: "u2", provider: "microsoft" }), null);
    assert.equal(await takePending(q, sealer, { nonce: "n1", shopId: "shopA", userId: "u1", provider: "microsoft" }), "verifier-one");
    assert.equal(await takePending(q, sealer, { nonce: "n1", shopId: "shopA", userId: "u1", provider: "microsoft" }), null, "replay refused");
    await savePending(q, sealer, { nonce: "n2", shopId: "shopA", userId: "u1", provider: "microsoft", verifier: "v2", expiresAt: Date.now() - 1000 });
    assert.equal(await takePending(q, sealer, { nonce: "n2", shopId: "shopA", userId: "u1", provider: "microsoft" }), null, "expired refused");
    await db.close();
  });
});

describe("token endpoint", () => {
  it("exchanges the code with the verifier and reads tid/oid/username", async () => {
    let sent: URLSearchParams | null = null;
    const t = await exchangeCode(app, "CODE", "VERIFIER", async (url, init) => {
      assert.equal(url, `https://login.microsoftonline.com/${TID}/oauth2/v2.0/token`);
      sent = new URLSearchParams(String(init?.body));
      return json({ access_token: "A1", refresh_token: "R1", expires_in: 3600, id_token: idToken({ tid: TID, oid: "o1", preferred_username: "dana@acme.com" }) });
    }, 0);
    assert.equal(sent!.get("code_verifier"), "VERIFIER");
    assert.equal(sent!.get("grant_type"), "authorization_code");
    assert.deepEqual([t.accessToken, t.refreshToken, t.tenantId, t.username, t.expiresAt], ["A1", "R1", TID, "dana@acme.com", 3_600_000]);
  });
  it("maps consent, revoked and throttled errors", () => {
    assert.equal(mapTokenError(400, { error: "invalid_grant", error_description: "AADSTS65001: consent" }).code, "consent");
    assert.equal(mapTokenError(400, { error: "consent_required" }).code, "consent");
    assert.equal(mapTokenError(400, { error: "invalid_grant", error_codes: [700082] }).code, "reconnect");
    assert.equal(mapTokenError(400, { error: "invalid_grant", error_description: "AADSTS50173 revoked" }).code, "reconnect");
    assert.equal(mapTokenError(401, { error: "invalid_client", error_codes: [7000222] }).code, "config");
    const th = mapTokenError(429, {}, "17");
    assert.equal(th.code, "throttled");
    assert.equal(th.retryAfter, 17);
  });
});

describe("refresh with rotation", () => {
  const base: MsTokens = { accessToken: "A1", refreshToken: "R1", expiresAt: 1_000_000, tenantId: TID, objectId: "o1", username: "dana@acme.com" };
  it("uses the cached token until 2 minutes before expiry, then rotates and saves", async () => {
    let now = 0;
    const saved: MsTokens[] = [];
    let calls = 0;
    const p = new MsTokenProvider({
      tokens: base,
      app,
      now: () => now,
      fetch: async (_u, init) => {
        calls++;
        assert.equal(new URLSearchParams(String(init?.body)).get("refresh_token"), calls === 1 ? "R1" : "R2");
        return json({ access_token: `A${calls + 1}`, refresh_token: `R${calls + 1}`, expires_in: 3600 });
      },
      save: async (t) => void saved.push(t),
      onRevoked: async () => assert.fail("not revoked"),
    });
    assert.equal(await p.token(), "A1");
    assert.equal(calls, 0);
    now = 1_000_000 - 60_000;
    assert.equal(await p.token(), "A2");
    assert.equal(saved.at(-1)!.refreshToken, "R2");
    assert.equal(saved.at(-1)!.tenantId, TID, "keeps identity across refresh");
    assert.equal(await p.token(true), "A3");
    assert.equal(saved.at(-1)!.refreshToken, "R3");
  });
  it("keeps the old refresh token when none is returned", async () => {
    const saved: MsTokens[] = [];
    const p = new MsTokenProvider({ tokens: base, app, now: () => 2_000_000, fetch: async () => json({ access_token: "AX", expires_in: 3600 }), save: async (t) => void saved.push(t), onRevoked: async () => {} });
    await p.token();
    assert.equal(saved[0].refreshToken, "R1");
  });
  it("revoked grant clears the stored account and asks to reconnect", async () => {
    let revoked = false;
    const p = new MsTokenProvider({
      tokens: base,
      app,
      now: () => 2_000_000,
      fetch: async () => json({ error: "invalid_grant", error_codes: [50173] }, 400),
      save: async () => assert.fail("no save"),
      onRevoked: async () => void (revoked = true),
    });
    await assert.rejects(p.token(), (e: MsAuthError) => e.code === "reconnect");
    assert.ok(revoked);
  });
});

describe("Graph adapter", () => {
  function graph(handler: (url: string, init?: RequestInit) => Response | Promise<Response>, tokens: string[] = ["T1", "T2"]) {
    const sleeps: number[] = [];
    let ti = 0;
    const forced: boolean[] = [];
    const g = new GraphAdapter({
      baseUrl: "https://graph.test/v1.0",
      token: async (force) => {
        forced.push(!!force);
        if (force) ti++;
        return tokens[Math.min(ti, tokens.length - 1)];
      },
      fetch: async (u, i) => handler(u, i),
      sleep: async (ms) => void sleeps.push(ms),
    });
    return { g, sleeps, forced };
  }

  it("retries 429 after Retry-After seconds", async () => {
    let n = 0;
    const { g, sleeps } = graph(() => (++n === 1 ? json({ error: { code: "TooManyRequests" } }, 429, { "retry-after": "3" }) : json({ id: "me", mail: "Dana@acme.com" })));
    assert.equal((await g.me()).mail, "dana@acme.com");
    assert.deepEqual(sleeps, [3000]);
  });
  it("gives up on long Retry-After with a friendly throttled error", async () => {
    const { g, sleeps } = graph(() => json({ error: { code: "TooManyRequests" } }, 429, { "retry-after": "120" }));
    await assert.rejects(g.verify(), (e: GraphError) => e.status === 429 && e.retryAfter === 120 && /120 seconds/.test(e.message));
    assert.deepEqual(sleeps, []);
  });
  it("on 401 forces one token refresh and retries", async () => {
    const { g, forced } = graph((_u, i) =>
      (i?.headers as Record<string, string>).authorization === "Bearer T1" ? json({ error: { code: "InvalidAuthenticationToken" } }, 401) : json({ id: "me" }),
    );
    await g.verify();
    assert.deepEqual(forced, [false, true]);
  });
  it("403 explains admin consent", async () => {
    const { g } = graph(() => json({ error: { code: "ErrorAccessDenied" } }, 403));
    await assert.rejects(g.mailboxes(), /admin consent/);
  });
  it("maps folders with unread counts and well-known roles", async () => {
    const { g } = graph((u) => {
      if (u.includes("/me/mailFolders?")) return json({ value: [{ id: "F-IN", displayName: "Inbox", unreadItemCount: 4, totalItemCount: 9 }, { id: "F-X", displayName: "Projects", unreadItemCount: 0, totalItemCount: 1 }] });
      if (u.includes("/mailFolders/inbox?")) return json({ id: "F-IN" });
      return json({ error: { code: "ErrorItemNotFound" } }, 404);
    });
    const boxes = await g.mailboxes();
    assert.deepEqual(boxes.map((b) => [b.name, b.role, b.unread]), [["Inbox", "inbox", 4], ["Projects", null, 0]]);
  });
  it("lists and searches", async () => {
    const seen: string[] = [];
    const msg = { id: "M1", conversationId: "C1", parentFolderId: "F-IN", from: { emailAddress: { name: "Sam", address: "Sam@acme.com" } }, subject: "Hi", isRead: false, flag: { flagStatus: "flagged" }, hasAttachments: true, receivedDateTime: "2026-10-12T12:00:00Z" };
    const { g } = graph((u) => {
      seen.push(decodeURIComponent(u));
      return json({ value: [msg], "@odata.count": 51 });
    });
    const page = await g.list({ mailboxId: "F-IN", position: 50 });
    assert.equal(page.total, 51);
    assert.deepEqual([page.items[0].unread, page.items[0].flagged, page.items[0].from[0].email], [true, true, "sam@acme.com"]);
    await g.list({ search: 'invoice "x"' });
    assert.match(seen[0], /\/mailFolders\/F-IN\/messages\?\$top=50&\$skip=50/);
    assert.match(seen[1], /\/me\/messages\?\$search="invoice x"/);
  });
  it("reply uses createReply, patches body, adds uploads, sends; refuses >3 MB", async () => {
    const calls: string[] = [];
    const { g } = graph((u, i) => {
      calls.push(`${i?.method ?? "GET"} ${u.replace("https://graph.test/v1.0", "")}`);
      if (u.endsWith("/createReply")) return json({ id: "D1" });
      return new Response(null, { status: 202 });
    });
    const base = { from: { name: null, email: "dana@acme.com" }, to: [{ name: null, email: "sam@acme.com" }], cc: [], bcc: [], subject: "Re: Hi", text: "ok", forwards: [] };
    await g.send({ ...base, uploads: [{ name: "a.txt", type: "text/plain", bytes: new Uint8Array(3) }], source: { id: "M1", kind: "reply" } });
    assert.deepEqual(calls, ["POST /me/messages/M1/createReply", "PATCH /me/messages/D1", "POST /me/messages/D1/attachments", "POST /me/messages/D1/send"]);
    calls.length = 0;
    await assert.rejects(g.send({ ...base, uploads: [{ name: "big.bin", type: "", bytes: new Uint8Array(3 * 1024 * 1024 + 1) }] }), /over 3 MB/);
    assert.deepEqual(calls, []);
  });
  it("new mail goes through /me/sendMail", async () => {
    let body: { message: { toRecipients: unknown[] } } | null = null;
    const { g } = graph((u, i) => {
      assert.ok(u.endsWith("/me/sendMail"));
      body = JSON.parse(String(i?.body));
      return new Response(null, { status: 202 });
    });
    await g.send({ from: { name: null, email: "dana@acme.com" }, to: [{ name: "Sam", email: "sam@acme.com" }], cc: [], bcc: [], subject: "x", text: "y", uploads: [], forwards: [] });
    assert.deepEqual(body!.message.toRecipients, [{ emailAddress: { address: "sam@acme.com", name: "Sam" } }]);
  });
});

describe("compose source", () => {
  it("reply drafts carry the source message for native threading", () => {
    const m = { id: "M1", threadId: "t", mailboxIds: [], from: [{ name: null, email: "sam@acme.com" }], to: [], cc: [], bcc: [], replyTo: [], subject: "Hi", preview: "", receivedAt: "2026-10-12T12:00:00Z", size: 0, unread: false, flagged: false, hasAttachment: false, messageId: [], references: [], sentAt: null, text: "x", html: null, attachments: [] };
    assert.deepEqual(replyDraft(m, "dana@acme.com", true).source, { id: "M1", kind: "replyAll" });
  });
});
