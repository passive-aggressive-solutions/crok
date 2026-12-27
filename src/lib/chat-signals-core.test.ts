import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, cpSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pullHeldSignals, SIGNAL_HOLD_SECONDS, type SignalQuery } from "./chat-signals-core.ts";

const root = join(import.meta.dirname, "..", "..");

describe("chat signal hold (two pollers)", () => {
  let q: SignalQuery;
  let convo: number;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    await db.exec(readFileSync(join(dir, "0018_chat.sql"), "utf8"));
    await db.exec(readFileSync(join(dir, "0024_chat_signals_hold.sql"), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    convo = (await q<{ id: number }>(
      `insert into chat_conversations (shop_id, kind, title, created_by) values ('shop', 'direct', '', 'caller') returning id`,
    ))[0].id;
  });

  async function signal(to: string, payload: string, ageSeconds = 0): Promise<number> {
    const rows = await q<{ id: number }>(
      `insert into chat_signals (conversation_id, from_user, to_user, payload, created_at)
       values ($1, 'caller', $2, $3, now() - ($4::int * interval '1 second'))
       returning id`,
      [convo, to, payload, ageSeconds],
    );
    return Number(rows[0].id);
  }

  it("the ring banner and the chat page both receive the offer and ICE", async () => {
    const offer = await signal("callee", "offer");
    const ice = await signal("callee", "ice");
    const banner = await pullHeldSignals(q, "callee", 0);
    const chat = await pullHeldSignals(q, "callee", 0);
    assert.deepEqual(banner.map((s) => [s.id, s.payload]), [[offer, "offer"], [ice, "ice"]]);
    assert.deepEqual(chat.map((s) => [s.id, s.payload]), [[offer, "offer"], [ice, "ice"]]);
    const left = await q<{ n: number }>(`select count(*)::int as n from chat_signals where to_user = 'callee'`);
    assert.equal(Number(left[0].n), 2);
    const claimed = await q<{ n: number }>(
      `select count(*)::int as n from chat_signals where to_user = 'callee' and taken_at is not null`,
    );
    assert.equal(Number(claimed[0].n), 2);
  });

  it("two in-flight polls both still see the offer", async () => {
    const id = await signal("racing", "offer-race");
    const [a, b] = await Promise.all([
      pullHeldSignals(q, "racing", 0),
      pullHeldSignals(q, "racing", 0),
    ]);
    assert.ok(a.some((s) => s.id === id && s.payload === "offer-race"));
    assert.ok(b.some((s) => s.id === id && s.payload === "offer-race"));
  });

  it("the claim sticks: a later poll does not move taken_at and still reads the row", async () => {
    const id = await signal("late", "offer-late");
    await pullHeldSignals(q, "late", 0);
    await q(`update chat_signals set taken_at = now() - interval '10 seconds' where id = $1`, [id]);
    const again = await pullHeldSignals(q, "late", 0);
    assert.equal(again.find((s) => s.id === id)?.payload, "offer-late");
    const stamp = await q<{ age: number }>(
      `select extract(epoch from (now() - taken_at))::int as age from chat_signals where id = $1`,
      [id],
    );
    assert.ok(Number(stamp[0].age) >= 9, "second poll must not take the row again");
  });

  it("a cursor on one desk does not hide the signal from the other", async () => {
    const offer = await signal("split", "offer-split");
    const banner = await pullHeldSignals(q, "split", 0);
    assert.equal(banner.at(-1)?.id, offer);
    const ice = await signal("split", "ice-split");
    const bannerNext = await pullHeldSignals(q, "split", offer);
    const chat = await pullHeldSignals(q, "split", 0);
    assert.deepEqual(bannerNext.map((s) => s.payload), ["ice-split"]);
    assert.deepEqual(chat.map((s) => s.id), [offer, ice]);
  });

  it("drops signals once the hold window has passed and keeps a fresh one", async () => {
    const stale = await signal("expire", "stale-offer", SIGNAL_HOLD_SECONDS + 1);
    const fresh = await signal("expire", "fresh-offer", 1);
    const got = await pullHeldSignals(q, "expire", 0);
    assert.deepEqual(got.map((s) => s.id), [fresh]);
    const still = await q<{ id: number }>(`select id from chat_signals where id = any($1::int[])`, [[stale, fresh]]);
    assert.deepEqual(still.map((r) => Number(r.id)), [fresh]);
  });

  it("does not deliver or claim another desk's signals", async () => {
    const mine = await signal("me", "mine");
    const theirs = await signal("them", "theirs");
    const got = await pullHeldSignals(q, "me", 0);
    assert.deepEqual(got.map((s) => s.id), [mine]);
    const other = await q<{ taken_at: string | null }>(`select taken_at from chat_signals where id = $1`, [theirs]);
    assert.equal(other[0].taken_at, null);
  });
});

describe("installer TURN TLS", () => {
  it("writes 5349, the cert paths, a turns: URL, and the firewall ports", () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-turn-"));
    mkdirSync(join(dir, "etc/crok"), { recursive: true });
    mkdirSync(join(dir, "etc/default"), { recursive: true });
    mkdirSync(join(dir, "opt/crok/modules"), { recursive: true });
    writeFileSync(join(dir, "etc/crok/crok.env"), "BETTER_AUTH_URL=https://crok.example.test\n");
    writeFileSync(join(dir, "etc/default/coturn"), "#TURNSERVER_ENABLED=0\n");
    cpSync(join(root, "packaging/modules/turnserver.conf.in"), join(dir, "opt/crok/modules/turnserver.conf.in"));
    const out = execFileSync(
      "sh",
      [
        "-c",
        `
        set -eu
        export CROK_MODULE_SOURCE_ONLY=1
        export CROK_ROOT="$1"
        . "$2"
        configure_chat
        `,
        "sh",
        dir,
        join(root, "packaging/lib/modules.sh"),
      ],
      { encoding: "utf8" },
    );
    const conf = readFileSync(join(dir, "etc/turnserver.conf"), "utf8");
    const env = readFileSync(join(dir, "etc/crok/crok.env"), "utf8");
    assert.match(conf, /^tls-listening-port=5349$/m);
    assert.match(conf, /^cert=\/etc\/coturn\/tls\/fullchain\.pem$/m);
    assert.match(conf, /^pkey=\/etc\/coturn\/tls\/privkey\.pem$/m);
    assert.match(conf, /^realm=crok\.example\.test$/m);
    assert.match(conf, /^no-tlsv1$/m);
    assert.match(conf, /^no-tlsv1_1$/m);
    const urls = env.match(/^TURN_URLS=(.*)$/m)?.[1];
    assert.equal(
      urls,
      "turn:crok.example.test:3478?transport=udp,turn:crok.example.test:3478?transport=tcp,turns:crok.example.test:5349?transport=tcp",
    );
    const secret = env.match(/^TURN_SECRET=(.*)$/m)?.[1] ?? "";
    assert.ok(secret.length >= 32);
    assert.match(conf, new RegExp(`^static-auth-secret=${secret}$`, "m"));
    assert.equal(out.includes(secret), false);
    assert.match(out, /UDP\+TCP 3478/);
    assert.match(out, /TCP 5349/);
    assert.match(out, /UDP 49160-49200/);
    assert.equal(readFileSync(join(dir, "etc/default/coturn"), "utf8").includes("TURNSERVER_ENABLED=1"), true);
  });

  it("opens 3478, 5349, and the relay range when the firewall is on", () => {
    const dir = mkdtempSync(join(tmpdir(), "crok-turn-fw-"));
    const bin = join(dir, "bin");
    mkdirSync(join(dir, "etc/crok"), { recursive: true });
    mkdirSync(join(dir, "etc/default"), { recursive: true });
    mkdirSync(join(dir, "opt/crok/modules"), { recursive: true });
    mkdirSync(bin);
    const log = join(dir, "ufw.log");
    writeFileSync(
      join(bin, "ufw"),
      `#!/bin/sh
if [ "$1" = status ]; then echo "Status: active"; exit 0; fi
printf '%s\\n' "$*" >> "${log}"
`,
    );
    chmodSync(join(bin, "ufw"), 0o755);
    writeFileSync(join(dir, "etc/crok/crok.env"), "BETTER_AUTH_URL=https://crok.example.test\nTURN_SECRET=abc123\n");
    writeFileSync(join(dir, "etc/default/coturn"), "TURNSERVER_ENABLED=1\n");
    cpSync(join(root, "packaging/modules/turnserver.conf.in"), join(dir, "opt/crok/modules/turnserver.conf.in"));
    execFileSync(
      "sh",
      [
        "-c",
        `
        set -eu
        export CROK_MODULE_SOURCE_ONLY=1
        export CROK_ROOT="$1"
        export PATH="$2:$PATH"
        . "$3"
        configure_chat
        `,
        "sh",
        dir,
        bin,
        join(root, "packaging/lib/modules.sh"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(
      readFileSync(log, "utf8"),
      "allow 3478/udp\nallow 3478/tcp\nallow 5349/tcp\nallow 49160:49200/udp\n",
    );
  });

  it("records the TURN container at " + ["192", "168", "15", "77"].join(".") + "/24", () => {
    const readme = readFileSync(join(root, "ops/turn/README.md"), "utf8");
    assert.match(readme, /192\.0\.2\.77\/24/);
    assert.equal(readme.includes(["192", "168", "15", "75"].join(".")), false);
  });
});
