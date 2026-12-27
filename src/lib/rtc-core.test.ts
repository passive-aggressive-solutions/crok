/**
 * Group-call tokens: shop scope, thread membership, and the LiveKit feature gate.
 * Another shop's owner or admin is refused. One-to-one ICE is not involved.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GROUP_MEMBER_CAP,
  GROUP_PUBLISHER_CAP,
  RECORDING_ROOT,
  ROOM_EMPTY_TIMEOUT_SECONDS,
  ROOM_MAX_PARTICIPANTS,
  RTC_NOT_GROUP,
  RTC_NOT_HOST,
  RTC_NOT_IN_SHOP,
  RTC_NOT_IN_THREAD,
  RTC_OFF,
  RTC_TTL_SECONDS,
  authorizeGroupToken,
  authorizeModerate,
  grantsFor,
  groupCallsAvailable,
  missingGroupCallTables,
  livekitApiBase,
  livekitConfigured,
  probeLiveKit,
  roomCreateOptions,
  roomNameFor,
  tokenHttpResponse,
  type RtcCaller,
  type RtcEnv,
  type RtcThread,
} from "./rtc-core.ts";
import { readTokenClaims, signGroupToken } from "./rtc-sign.ts";

const env: RtcEnv = {
  LIVEKIT_URL: "wss://rtc.example.test:7880",
  LIVEKIT_API_KEY: "devkey",
  LIVEKIT_API_SECRET: "secret-not-for-clients",
};

const dougThread = (): RtcThread => ({
  id: 9,
  shopId: "doug",
  kind: "group",
  createdBy: "pam",
  memberIds: ["pam", "lee", "zed"],
});

const member = (over: Partial<RtcCaller> = {}): RtcCaller => ({
  userId: "lee",
  shopId: "doug",
  platformDeveloper: false,
  isOwner: false,
  role: "viewer",
  ...over,
});

function decide(over: Partial<Parameters<typeof authorizeGroupToken>[0]> = {}) {
  return authorizeGroupToken({
    userId: "lee",
    env,
    reachable: true,
    caller: member(),
    thread: dougThread(),
    openStartedBy: "pam",
    openPublishers: 1,
    ...over,
  });
}

describe("feature gate", () => {
  it("stays off when LIVEKIT_URL, the key, or the secret is missing", () => {
    assert.equal(livekitConfigured({}), false);
    assert.equal(livekitConfigured({ LIVEKIT_URL: env.LIVEKIT_URL }), false);
    assert.equal(livekitConfigured({ LIVEKIT_URL: env.LIVEKIT_URL, LIVEKIT_API_KEY: "k" }), false);
    assert.equal(groupCallsAvailable(env, true), true);
    assert.equal(groupCallsAvailable(env, false), false);
    assert.equal(groupCallsAvailable({ LIVEKIT_URL: env.LIVEKIT_URL }, true), false);
    assert.equal(missingGroupCallTables(Object.assign(new Error('relation "chat_calls" does not exist'), { code: "42P01" })), true);
    assert.equal(missingGroupCallTables(new Error("connection refused")), false);
  });

  it("refuses a token when the server is unset or unreachable, even for a member", () => {
    for (const input of [
      { env: {} as RtcEnv, reachable: true },
      { env, reachable: false },
      { env: { LIVEKIT_URL: env.LIVEKIT_URL, LIVEKIT_API_KEY: "k" }, reachable: true },
    ]) {
      const d = decide(input);
      assert.equal(d.ok, false);
      if (!d.ok) {
        assert.equal(d.status, 503);
        assert.equal(d.error, RTC_OFF);
      }
    }
  });

  it("probe: unset is not set up, an answer is reachable, a failure is not", async () => {
    const off = await probeLiveKit({}, fetch);
    assert.equal(off.reachable, false);
    assert.equal(off.detail, "not set up");

    const up = await probeLiveKit(env, async () => new Response("OK", { status: 200 }));
    assert.equal(up.reachable, true);
    assert.match(up.detail, /reachable · rtc\.example\.test:7880/);
    assert.ok(!up.detail.includes("secret-not-for-clients"));

    const missingCreds = await probeLiveKit(
      { LIVEKIT_URL: env.LIVEKIT_URL },
      async () => new Response("OK", { status: 200 }),
    );
    assert.equal(missingCreds.reachable, true);
    assert.match(missingCreds.detail, /credentials missing/);
    assert.equal(groupCallsAvailable({ LIVEKIT_URL: env.LIVEKIT_URL }, missingCreds.reachable), false);

    const down = await probeLiveKit(env, async () => {
      throw new Error("connect ECONNREFUSED");
    });
    assert.equal(down.reachable, false);
    assert.match(down.detail, /not reachable/);

    const hung: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const timed = await probeLiveKit(env, hung, 30);
    assert.equal(timed.reachable, false);
  });
});

describe("token authz", () => {
  it("refuses signed-out callers", () => {
    const d = decide({ userId: null, caller: null });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.status, 401);
  });

  it("refuses a same-shop non-member, including the shop owner", () => {
    const owner: RtcCaller = {
      userId: "doug-owner",
      shopId: "doug",
      platformDeveloper: false,
      isOwner: true,
      role: "owner",
    };
    const d = decide({ userId: "doug-owner", caller: owner });
    assert.equal(d.ok, false);
    if (!d.ok) {
      assert.equal(d.status, 403);
      assert.equal(d.error, RTC_NOT_IN_THREAD);
    }
  });

  it("refuses another shop's owner even when a membership row exists", () => {
    const owner: RtcCaller = {
      userId: "zed",
      shopId: "zed",
      platformDeveloper: false,
      isOwner: true,
      role: "owner",
    };
    const d = decide({ userId: "zed", caller: owner });
    assert.equal(d.ok, false);
    if (!d.ok) {
      assert.equal(d.status, 403);
      assert.equal(d.error, RTC_NOT_IN_SHOP);
    }
  });

  it("refuses another shop's admin the same way", () => {
    const admin: RtcCaller = {
      userId: "zed",
      shopId: "zed",
      platformDeveloper: false,
      isOwner: false,
      role: "admin",
    };
    const d = decide({ userId: "zed", caller: admin });
    assert.equal(d.ok, false);
    if (!d.ok) {
      assert.equal(d.status, 403);
      assert.equal(d.error, RTC_NOT_IN_SHOP);
    }
  });

  it("a shop role named developer does not cross shops", () => {
    const dev: RtcCaller = {
      userId: "zed",
      shopId: "zed",
      platformDeveloper: false,
      isOwner: false,
      role: "developer",
    };
    const d = decide({ userId: "zed", caller: dev });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.error, RTC_NOT_IN_SHOP);
  });

  it("the platform developer may join another shop's thread they belong to", () => {
    const dev: RtcCaller = {
      userId: "zed",
      shopId: "platform",
      platformDeveloper: true,
      isOwner: false,
      role: "developer",
    };
    const d = decide({ userId: "zed", caller: dev });
    assert.equal(d.ok, true);
    if (d.ok) {
      assert.equal(d.role, "host");
      assert.equal(d.room, "shop-doug-c9");
    }
  });

  it("the platform developer still has to be a member", () => {
    const dev: RtcCaller = {
      userId: "outsider",
      shopId: "platform",
      platformDeveloper: true,
      isOwner: false,
      role: "developer",
    };
    const d = decide({ userId: "outsider", caller: dev });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.error, RTC_NOT_IN_THREAD);
  });

  it("keeps one-to-one threads off the group token", () => {
    const thread = { ...dougThread(), kind: "direct", memberIds: ["pam", "lee"] };
    const d = decide({ thread });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.error, RTC_NOT_GROUP);
  });

  it("names the room from the shop and the thread id", () => {
    assert.equal(roomNameFor("doug", 9), "shop-doug-c9");
    assert.equal(roomNameFor("a/b c", 12), "shop-abc-c12");
    assert.equal(GROUP_MEMBER_CAP, 50);
    assert.equal(GROUP_PUBLISHER_CAP, 50);
    const d = decide();
    assert.equal(d.ok, true);
    if (d.ok) {
      assert.equal(d.room, roomNameFor("doug", 9));
      assert.equal(d.ttlSeconds, RTC_TTL_SECONDS);
      assert.equal(d.role, "participant");
    }
  });

  it("grants host to the starter and to an owner of this shop, participant otherwise", () => {
    const starter = decide({
      userId: "pam",
      caller: member({ userId: "pam" }),
      openStartedBy: null,
    });
    assert.equal(starter.ok && starter.role, "host");
    const owner = decide({
      userId: "lee",
      caller: member({ isOwner: true, role: "owner" }),
    });
    assert.equal(owner.ok && owner.role, "host");
    const peer = decide();
    assert.equal(peer.ok && peer.role, "participant");
    if (peer.ok) {
      const grant = grantsFor(peer);
      assert.equal(grant.roomAdmin, false);
      assert.equal(grant.canPublish, true);
      assert.ok(grant.canPublishSources.includes("screen_share"));
      assert.ok(grant.canPublishSources.includes("screen_share_audio"));
      assert.equal(grant.canPublishData, true);
    }
    if (starter.ok) assert.equal(grantsFor(starter).roomAdmin, true);
  });

  it("new joiners past the publisher cap can listen and chat, not publish", () => {
    const d = decide({ openPublishers: GROUP_PUBLISHER_CAP });
    assert.equal(d.ok, true);
    if (d.ok) {
      assert.equal(d.publish, false);
      const grant = grantsFor(d);
      assert.equal(grant.canPublish, false);
      assert.deepEqual(grant.canPublishSources, []);
      assert.equal(grant.canSubscribe, true);
      assert.equal(grant.canPublishData, true);
      assert.equal(grant.roomAdmin, false);
    }
  });

  it("a participant cannot mute or remove someone", () => {
    const d = authorizeModerate({
      userId: "lee",
      env,
      reachable: true,
      caller: member(),
      thread: dougThread(),
      openStartedBy: "pam",
      targetUserId: "pam",
    });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.error, RTC_NOT_HOST);
  });

  it("another shop's owner cannot mute", () => {
    const d = authorizeModerate({
      userId: "zed",
      env,
      reachable: true,
      caller: member({ userId: "zed", shopId: "zed", isOwner: true, role: "owner" }),
      thread: dougThread(),
      openStartedBy: "pam",
      targetUserId: "lee",
    });
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.error, RTC_NOT_IN_SHOP);
  });
});

describe("signed token", () => {
  it("puts host and participant grants in a short-lived JWT and leaves the secret out", async () => {
    const host = decide({ userId: "pam", caller: member({ userId: "pam" }), openStartedBy: "pam" });
    assert.equal(host.ok, true);
    if (!host.ok) return;
    const token = await signGroupToken(env, "Pam", host);
    assert.ok(!token.includes(env.LIVEKIT_API_SECRET!));
    const claims = await readTokenClaims(env, token);
    assert.equal(claims.sub, "pam");
    assert.equal(claims.name, "Pam");
    assert.equal(claims.video?.room, "shop-doug-c9");
    assert.equal(claims.video?.roomAdmin, true);
    assert.equal(claims.video?.roomJoin, true);
    const sources = (claims.video?.canPublishSources ?? []).map(String);
    assert.ok(sources.includes("screen_share"));
    assert.ok(sources.includes("screen_share_audio"));
    const exp = Number(claims.exp);
    const nbf = Number(claims.nbf ?? claims.iat);
    assert.ok(exp - nbf <= RTC_TTL_SECONDS + 5);
    assert.ok(exp - nbf >= RTC_TTL_SECONDS - 5);

    const peer = decide();
    assert.equal(peer.ok, true);
    if (!peer.ok) return;
    const participant = await signGroupToken(env, "Lee", peer);
    const seen = await readTokenClaims(env, participant);
    assert.equal(seen.video?.roomAdmin, false);
    assert.equal(seen.video?.canPublish, true);

    const res = tokenHttpResponse(
      { ok: true, body: { token: participant, url: env.LIVEKIT_URL, room: peer.room } },
      env.LIVEKIT_API_SECRET!,
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    const body = await res.text();
    assert.ok(!body.includes(env.LIVEKIT_API_SECRET!));

    const refused = tokenHttpResponse({ ok: false, status: 403, error: RTC_NOT_IN_SHOP }, env.LIVEKIT_API_SECRET!);
    assert.equal(refused.status, 403);
    assert.ok(!(await refused.text()).includes("secret-not-for-clients"));
  });
});

describe("room create", () => {
  it("talks to https://rtc.crok.us.com when browsers use the wss URL", () => {
    const url = "wss://rtc.crok.us.com";
    assert.equal(livekitApiBase({ LIVEKIT_URL: url }), "https://rtc.crok.us.com");
    assert.equal(livekitApiBase({ LIVEKIT_URL: "wss://rtc.crok.us.com/rtc" }), "https://rtc.crok.us.com");
  });

  it("creates a bounded room before anyone can join", () => {
    const opts = roomCreateOptions("shop-doug-c9");
    assert.equal(opts.name, "shop-doug-c9");
    assert.equal(opts.emptyTimeout, ROOM_EMPTY_TIMEOUT_SECONDS);
    assert.equal(opts.emptyTimeout, 300);
    assert.equal(opts.maxParticipants, ROOM_MAX_PARTICIPANTS);
    assert.equal(opts.maxParticipants, 50);
    assert.equal(RECORDING_ROOT, "/srv/recordings");
  });
});

describe("wiring", () => {
  it("the token route is signed-in only and does not read the secret itself", () => {
    const route = readFileSync(new URL("../routes/api/rtc/token.ts", import.meta.url), "utf8");
    assert.match(route, /authorizeRoute/);
    assert.match(route, /issueGroupToken/);
    assert.doesNotMatch(route, /LIVEKIT_API_SECRET/);
  });

  it("creates the LiveKit room before the join token and does not add a fourth env", () => {
    const server = readFileSync(new URL("./rtc.server.ts", import.meta.url), "utf8");
    const createAt = server.indexOf("await api.createRoom");
    const signAt = server.indexOf("await signGroupToken");
    assert.ok(createAt > 0 && signAt > createAt);
    assert.match(server, /listRooms\(\[room\]\)/);
    assert.doesNotMatch(server, /LIVEKIT_API_URL/);
    assert.doesNotMatch(server, /S3Upload|s3:\/\//);
    const notes = readFileSync(new URL("../../ops/livekit/README.md", import.meta.url), "utf8");
    assert.match(notes, /wss:\/\/rtc\.crok\.us\.com/);
    assert.match(notes, /https:\/\/rtc\.crok\.us\.com/);
    assert.match(notes, /192\.0\.2\.78:7880/);
    assert.match(notes, /\/srv\/recordings\//);
    assert.match(notes, /not S3/);
    assert.doesNotMatch(notes, /LIVEKIT_API_URL/);
  });

  it("group size uses the shared cap and one-to-one ICE is untouched", () => {
    const chat = readFileSync(new URL("./chat.ts", import.meta.url), "utf8");
    assert.match(chat, /GROUP_MEMBER_CAP/);
    assert.doesNotMatch(chat, /max\(12\)/);
    const ice = readFileSync(new URL("../routes/api/ice.ts", import.meta.url), "utf8");
    assert.match(ice, /iceResponse/);
    assert.doesNotMatch(ice, /livekit/);
  });

  it("migration 0079 is shop-scoped call tables", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`create table chat_conversations (id serial primary key)`);
    const sql = readFileSync(new URL("../../migrations/0079_chat_calls.sql", import.meta.url), "utf8");
    await db.exec(sql);
    await db.query(
      `insert into chat_conversations (id) values (9)`,
    );
    await db.query(
      `insert into chat_calls (shop_id, thread_id, room, started_by) values ('doug', 9, 'shop-doug-c9', 'pam')`,
    );
    await assert.rejects(
      db.query(
        `insert into chat_calls (shop_id, thread_id, room, started_by) values ('doug', 9, 'shop-doug-c9', 'lee')`,
      ),
    );
    await db.query(
      `insert into chat_calls (shop_id, thread_id, room, started_by) values ('zed', 9, 'shop-zed-c9', 'zed')`,
    );
    const doug = await db.query<{ n: number }>(`select count(*)::int as n from chat_calls where shop_id = 'doug'`);
    assert.equal(Number(doug.rows[0].n), 1);
  });
});
