import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  CALL_PUSH_MAX,
  CALL_RING_TIMEOUT_MS,
  callOpenPath,
  callerLabel,
  closePush,
  devicesToRing,
  missedCallLine,
  nextRingState,
  offerPush,
  offerTitle,
  parseCallSearch,
  publicCallPush,
  pushRateAllows,
  readVapid,
  ringTimedOut,
  signalKind,
  subscriptionOwnedBy,
  testRingAllowed,
  type PushDeviceRow,
} from "./call-phone-ring-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const ada: PushDeviceRow = {
  userId: "ada",
  endpoint: "https://push.example/ada",
  p256dh: "p256dhkey1",
  authKey: "authkey01",
  phoneRing: true,
};
const adaOff: PushDeviceRow = { ...ada, endpoint: "https://push.example/ada-off", phoneRing: false };
const bea: PushDeviceRow = {
  userId: "bea",
  endpoint: "https://push.example/bea",
  p256dh: "p256dhkey2",
  authKey: "authkey02",
  phoneRing: true,
};

describe("phone ring dispatch", () => {
  it("rings only the callee's phones that opted in", () => {
    const picked = devicesToRing([ada, adaOff, bea, { ...ada, endpoint: "http://push.example/plain" }], "ada");
    assert.deepEqual(picked.map((row) => row.endpoint), ["https://push.example/ada"]);
    assert.deepEqual(devicesToRing([ada, bea], "bea").map((row) => row.userId), ["bea"]);
    assert.deepEqual(devicesToRing([ada], ""), []);
  });

  it("drops a duplicate endpoint and a key that is not a push key", () => {
    const dupes = devicesToRing([ada, { ...ada }, { ...ada, p256dh: "short" }], "ada");
    assert.equal(dupes.length, 1);
  });

  it("builds a call alert from the name and the kind, and leaves the offer body out", () => {
    const signal = JSON.stringify({
      t: "offer",
      media: "video",
      sdp: { type: "offer", sdp: "v=0 secret-line" },
    });
    assert.deepEqual(signalKind(signal), { t: "offer", media: "video" });
    const push = offerPush({ callerName: "Ada", media: "video", conversationId: 7, ringId: 42 });
    assert.equal(push.title, "Ada is calling · video");
    assert.equal(push.tag, "crok-call-42");
    assert.equal(offerTitle("Bea", "audio"), "Bea is calling · voice");
    assert.equal(offerTitle("Bea", "group"), "Bea started a group call");
    const packed = publicCallPush({ ...push, body: "secret-line" } as typeof push & { body?: string });
    const json = JSON.stringify(packed);
    assert.equal(json.includes("secret-line"), false);
    assert.equal(json.includes("sdp"), false);
    assert.deepEqual(Object.keys(JSON.parse(json)).sort(), ["conversationId", "kind", "media", "ringId", "tag", "title"]);
  });

  it("refuses an email address as the caller label", () => {
    assert.equal(callerLabel("ada@shop.example"), "Someone");
    assert.equal(offerTitle("ada@shop.example", "audio"), "Someone is calling · voice");
  });

  it("rate-limits a caller and still allows one more under the cap", () => {
    assert.equal(pushRateAllows(CALL_PUSH_MAX - 1, 1), true);
    assert.equal(pushRateAllows(CALL_PUSH_MAX, 1), false);
    assert.equal(pushRateAllows(20, 8, 24), false);
    assert.equal(pushRateAllows(2, 1, 2), false);
  });
});

describe("no answer becomes a missed call", () => {
  it("waits 45 seconds, then the ringing row is missed", () => {
    assert.equal(CALL_RING_TIMEOUT_MS, 45_000);
    const started = 1_000_000;
    assert.equal(ringTimedOut(started, started + 44_999), false);
    assert.equal(ringTimedOut(started, started + 45_000), true);
    assert.equal(nextRingState("ringing", "timeout"), "missed");
    assert.equal(nextRingState("answered", "timeout"), "answered");
    assert.equal(nextRingState("ringing", "cancel"), "cancelled");
    assert.equal(nextRingState("ringing", "decline"), "declined");
  });

  it("writes a missed line both people can read, with the clock left to the desk", () => {
    const line = missedCallLine("Ada", "video");
    assert.equal(line, "Missed video call from Ada");
    assert.equal(line.toLowerCase().includes("utc"), false);
    assert.equal(missedCallLine("Ada", "audio"), "Missed voice call from Ada");
    const follow = closePush({ callerName: "Ada", media: "video", conversationId: 7, ringId: 42, missed: true });
    assert.equal(follow.kind, "close");
    assert.equal(follow.missed, true);
    assert.equal(follow.title, "Missed call from Ada");
    assert.equal(follow.tag, "crok-call-42");
  });

  it("opens the thread and accepts from the phone", () => {
    assert.equal(callOpenPath(7, true), "/chat?call=7&accept=1");
    assert.deepEqual(parseCallSearch({ call: "7", accept: "1" }), { call: 7, accept: 1 });
    assert.deepEqual(parseCallSearch({ call: "0" }), {});
  });
});

describe("subscription ownership", () => {
  it("only the owner may change a subscription", () => {
    assert.equal(subscriptionOwnedBy("ada", "ada"), true);
    assert.equal(subscriptionOwnedBy("ada", "bea"), false);
    assert.equal(subscriptionOwnedBy("ada", " "), false);
    assert.equal(subscriptionOwnedBy("ada", ""), false);
  });

  it("spaces test rings", () => {
    assert.equal(testRingAllowed(null, 10_000), true);
    assert.equal(testRingAllowed(10_000, 20_000), false);
    assert.equal(testRingAllowed(10_000, 25_000), true);
  });

  it("keeps the private key off the public half", () => {
    assert.equal(readVapid({}), null);
    const vapid = readVapid({
      CROK_VAPID_PUBLIC_KEY: "public-key",
      CROK_VAPID_PRIVATE_KEY: "private-key",
    });
    assert.equal(vapid?.publicKey, "public-key");
    assert.equal(vapid?.subject, "mailto:crok@localhost");
    assert.equal(readVapid({ CROK_VAPID_PUBLIC_KEY: "public-key", CROK_VAPID_PRIVATE_KEY: "private-key", CROK_VAPID_SUBJECT: "not-a-url" }), null);
  });

  it("forces row security by user and the down file removes it", async () => {
    const up = read("migrations/0258_call_phone_ring.sql");
    const down = read("migrations/down/0258_call_phone_ring.sql");
    assert.match(up, /force row level security/);
    assert.match(up, /user_id = current_setting\('crok\.user_id', true\)/);
    assert.match(up, /caller_id = current_setting\('crok\.user_id', true\)/);
    assert.match(down, /drop table if exists call_push_devices/);
    assert.match(read("src/lib/call-phone-ring.ts"), /authMiddleware/);
    assert.match(read("src/routes/api/call-ring.ts"), /authorizeRoute\(/);
    assert.match(read("public/crok-sw.js"), /Answer/);
    assert.match(read("public/crok-sw.js"), /Decline/);
    assert.match(read("public/crok-sw.js"), /\/api\/call-ring/);
    const manifest = JSON.parse(read("public/crok.webmanifest")) as { name: string; display: string; icons: { sizes: string }[] };
    assert.equal(manifest.name, "CROK");
    assert.equal(manifest.display, "standalone");
    assert.ok(manifest.icons.some((icon) => icon.sizes.includes("192")));
    assert.ok(manifest.icons.some((icon) => icon.sizes.includes("512")));

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(read("migrations/0019_chat_prefs.sql"));
    await db.exec(up);
    await db.exec(up);
    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'call_ring_rls') then
          create role call_ring_rls nologin nosuperuser nobypassrls;
        end if;
      end $$;
    `);
    await db.exec(`grant usage on schema public to call_ring_rls`);
    await db.exec(`grant select, insert, update, delete on call_push_devices, call_phone_rings, chat_prefs to call_ring_rls`);
    await db.exec(`grant usage, select, update on all sequences in schema public to call_ring_rls`);

    const as = async <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
      await db.exec("begin");
      try {
        await db.exec("set local role call_ring_rls");
        await db.query(`select set_config('crok.user_id', $1, true)`, [userId]);
        const result = await fn();
        await db.exec("commit");
        return result;
      } catch (err) {
        try {
          await db.exec("rollback");
        } catch {
          /* already closed */
        }
        throw err;
      }
    };

    await as("ada", () =>
      db.query(
        `insert into call_push_devices (user_id, endpoint, p256dh, auth_key, phone_ring)
         values ('ada', 'https://push.example/ada', 'p256dhkey1', 'authkey01', true)`,
      ),
    );
    const adaSees = await as("ada", async () => (await db.query<{ n: number }>(`select count(*)::int as n from call_push_devices`)).rows[0]?.n);
    assert.equal(Number(adaSees), 1);
    const beaSees = await as("bea", async () => (await db.query<{ n: number }>(`select count(*)::int as n from call_push_devices`)).rows[0]?.n);
    assert.equal(Number(beaSees), 0);
    const stolen = await as("bea", async () => {
      await db.query(`update call_push_devices set phone_ring = false where user_id = 'ada'`);
      return (await db.query<{ n: number }>(`select count(*)::int as n from call_push_devices where phone_ring = false`)).rows[0]?.n;
    });
    assert.equal(Number(stolen), 0);
    await assert.rejects(
      as("bea", () =>
        db.query(
          `insert into call_push_devices (user_id, endpoint, p256dh, auth_key, phone_ring)
           values ('ada', 'https://push.example/stolen', 'p256dhkey9', 'authkey09', true)`,
        ),
      ),
    );
    const still = await as("ada", async () => (await db.query<{ phone_ring: boolean }>(`select phone_ring from call_push_devices`)).rows[0]?.phone_ring);
    assert.equal(still, true);

    await db.exec(down);
    const gone = await db.query<{ t: string | null }>(`select to_regclass('public.call_push_devices')::text as t`);
    assert.equal(gone.rows[0]?.t, null);
  });
});
