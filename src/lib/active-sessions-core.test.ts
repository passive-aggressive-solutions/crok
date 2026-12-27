import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  ACTIVE_OTHERS_EXIT,
  ACTIVE_SESSIONS_SQL,
  activeSessionExit,
  activeSessionsJson,
  collapseSessions,
  formatActiveSessions,
  formatShopEt,
  listActiveSessions,
  otherUserCount,
  parseWindow,
  type SqlQuery,
} from "./active-sessions-core.ts";

const root = join(import.meta.dirname, "..", "..");

describe("active session window and exit", () => {
  it("defaults to 30 minutes and accepts hours", () => {
    assert.equal(parseWindow(""), 30);
    assert.equal(parseWindow("30m"), 30);
    assert.equal(parseWindow("45"), 45);
    assert.equal(parseWindow("2h"), 120);
    assert.throws(() => parseWindow("0m"), /30m/);
    assert.throws(() => parseWindow("25h"), /24 hours/);
    assert.throws(() => parseWindow("soon"), /30m/);
  });

  it("exits 0 when nobody else is active and 3 when someone is", () => {
    assert.equal(activeSessionExit([]), 0);
    assert.equal(activeSessionExit([{ email: "owner@example.test", excluded: true }]), 0);
    assert.equal(otherUserCount([{ email: "owner@example.test", excluded: true }, { email: "pat@example.test", excluded: false }]), 1);
    assert.equal(activeSessionExit([{ email: "pat@example.test", excluded: false }]), ACTIVE_OTHERS_EXIT);
    assert.equal(ACTIVE_OTHERS_EXIT, 3);
  });

  it("formats the shop clock without a UTC label", () => {
    const stamp = formatShopEt("2026-11-16T19:12:00.000Z");
    assert.match(stamp, /2:12 PM ET/);
    assert.doesNotMatch(stamp, /UTC/i);
  });

  it("keeps the select free of writes and session keys", () => {
    assert.match(ACTIVE_SESSIONS_SQL, /select/i);
    assert.doesNotMatch(ACTIVE_SESSIONS_SQL, /\b(insert|update|delete|truncate|alter|drop)\b/i);
    assert.doesNotMatch(ACTIVE_SESSIONS_SQL, /"token"|\stoken\b/);
    const admin = readFileSync(join(root, "scripts/crok-admin.mjs"), "utf8");
    const start = admin.indexOf("async function activeSessions");
    const end = admin.indexOf("async function patchNotice");
    const body = admin.slice(start, end);
    assert.match(body, /begin read only/);
    assert.doesNotMatch(body, /\b(insert|update|delete|truncate)\b/i);
  });
});

describe("active sessions against PGLite", () => {
  let close: () => Promise<void> = async () => {};

  after(async () => {
    await close();
  });

  it("lists recent unexpired sessions and ignores the rest", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    close = () => db.close();
    await db.exec(`
      create table "user" (
        id text primary key,
        email text not null unique
      );
      create table session (
        id text primary key,
        "expiresAt" timestamptz not null,
        token text not null unique,
        "createdAt" timestamptz not null default now(),
        "updatedAt" timestamptz not null,
        "ipAddress" text,
        "userAgent" text,
        "userId" text not null
      );
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table shop_roles (
        id serial primary key,
        shop_id text not null,
        slug text not null,
        label text not null
      );
      create table company (
        id int primary key,
        name text not null default '',
        shop_id text not null default ''
      );
    `);
    await db.exec(`
      insert into "user" (id, email) values
        ('ada', 'Ada@example.test'),
        ('owner', 'owner@example.test'),
        ('old', 'old@example.test'),
        ('gone', 'gone@example.test');
      insert into company (id, name, shop_id) values (1, 'North Shop', 'north');
      insert into shop_roles (shop_id, slug, label) values
        ('north', 'estimator', 'Estimator'),
        ('south', 'admin', 'Admin');
      insert into employees (shop_id, user_id, name, role) values
        ('north', 'ada', 'Ada', 'estimator'),
        ('south', 'ada', 'Ada', 'admin'),
        ('north', 'owner', 'Owner', 'admin');
      insert into session (id, "expiresAt", token, "updatedAt", "ipAddress", "userAgent", "userId") values
        ('s-ada', now() + interval '1 day', 'do-not-print-sess', now() - interval '10 minutes', '192.0.2.8', 'TestAgent', 'ada'),
        ('s-owner', now() + interval '1 day', 'owner-row', now() - interval '5 minutes', '192.0.2.9', '', 'owner'),
        ('s-old', now() + interval '1 day', 'old-row', now() - interval '2 hours', '192.0.2.10', 'OldAgent', 'old'),
        ('s-gone', now() - interval '1 minute', 'gone-row', now() - interval '1 minute', '192.0.2.11', 'GoneAgent', 'gone');
    `);
    const q: SqlQuery = async <T,>(text: string, params?: unknown[]) => (await db.query(text, params ?? [])).rows as T[];
    const rows = await listActiveSessions(q, 30);
    const sessions = collapseSessions(rows, ["Owner@example.test"]);
    const packed = `${JSON.stringify(sessions)}\n${formatActiveSessions(sessions, 30)}\n${activeSessionsJson(sessions, 30)}`;
    assert.equal(sessions.some((row) => row.email === "old@example.test"), false);
    assert.equal(sessions.some((row) => row.email === "gone@example.test"), false);
    const ada = sessions.find((row) => row.email === "ada@example.test");
    assert.ok(ada);
    assert.equal(ada.excluded, false);
    assert.equal(ada.ip, "192.0.2.8");
    assert.equal(ada.userAgent, "TestAgent");
    assert.match(ada.role, /Admin/);
    assert.match(ada.role, /Estimator/);
    assert.match(ada.shop, /North Shop/);
    assert.match(ada.shop, /south/);
    assert.match(ada.lastActivity, /ET/);
    assert.doesNotMatch(ada.lastActivity, /UTC/i);
    const owner = sessions.find((row) => row.email === "owner@example.test");
    assert.equal(owner?.excluded, true);
    assert.equal(activeSessionExit(sessions), 3);
    assert.match(formatActiveSessions(sessions, 30), /other users: 1/);
    assert.match(formatActiveSessions(sessions, 30), /\(excluded\)/);
    assert.doesNotMatch(packed, /do-not-print-sess/);
    const onlyOwner = collapseSessions(rows.filter((row) => String(row.email) === "owner@example.test"), ["owner@example.test"]);
    assert.equal(activeSessionExit(onlyOwner), 0);
    assert.match(formatActiveSessions(onlyOwner, 30), /No other users are active/);
    const json = JSON.parse(activeSessionsJson(onlyOwner, 30)) as { otherUsers: number; sessions: { ip: string | null }[] };
    assert.equal(json.otherUsers, 0);
    assert.equal(json.sessions[0]?.ip, "192.0.2.9");
  });
});
