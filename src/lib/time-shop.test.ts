/**
 * Shop time rules: owner and admin write them, everyone else can only read,
 * and the migration copies the shop owner's prefs without touching Weekend OT.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Query } from "./approvals-settings.ts";
import { SHOP_TIME_FORBIDDEN, readShopTime, writeShopTime } from "./time-shop.ts";

const migration = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0110_shop_time_rules.sql"), "utf8");

describe("who may change shop time", () => {
  it("refuses everyone except an owner or admin, including Weekend OT", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table time_shop_settings (
        shop_id text primary key,
        weekend_ot boolean not null default false,
        week_start text not null default 'Monday',
        day_hours text not null default '8',
        week_hours text not null default '40',
        clock_style text not null default 'ampm'
      )
    `);
    const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query(text, params)).rows as T[];
    assert.deepEqual(await readShopTime(q, "shop"), {
      weekStart: "Monday",
      dayHours: "8",
      weekHours: "40",
      weekendOt: false,
      clockStyle: "ampm",
    });
    const same = { weekStart: "Monday", dayHours: "8", weekHours: "40", weekendOt: false, clockStyle: "ampm" as const };
    for (const role of ["field", "estimator", "accounting", "developer"]) {
      await assert.rejects(() => writeShopTime(q, { role }, "shop", same), new RegExp(SHOP_TIME_FORBIDDEN));
      await assert.rejects(() => writeShopTime(q, { role }, "shop", { ...same, weekendOt: true }), /owner or admin/);
    }
    assert.equal((await readShopTime(q, "shop")).weekendOt, false);
    const saved = await writeShopTime(q, { role: "admin" }, "shop", {
      weekStart: "Sunday",
      dayHours: "7.5",
      weekHours: "36",
      weekendOt: true,
      clockStyle: "military",
    });
    assert.deepEqual(saved, {
      weekStart: "Sunday",
      dayHours: "7.5",
      weekHours: "36",
      weekendOt: true,
      clockStyle: "military",
    });
    await assert.rejects(
      () => writeShopTime(q, { role: "field" }, "shop", { ...saved, weekendOt: false }),
      /owner or admin/,
    );
    assert.equal((await readShopTime(q, "shop")).weekendOt, true);
    const cleared = await writeShopTime(q, { role: "field", isOwner: true }, "shop", { ...saved, weekendOt: false, clockStyle: "ampm" });
    assert.equal(cleared.weekendOt, false);
    assert.equal(cleared.clockStyle, "ampm");
    await assert.rejects(
      () => writeShopTime(q, { role: "owner" }, "shop", { ...saved, dayHours: "0" }),
      /Day hours/,
    );
  });
});

describe("migration copies the owner's prefs and leaves Weekend OT alone", () => {
  it("does not copy the old per-person weekend switch", () => {
    assert.match(migration, /clock_style = excluded\.clock_style/);
    assert.doesNotMatch(migration, /p\.weekend_ot/);
    assert.doesNotMatch(migration, /weekend_ot = excluded/);
  });

  it("takes week, day, cap and clock from the owner, and keeps the shop weekend switch", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null,
        user_id text,
        name text not null,
        email text not null default '',
        role text not null default 'estimator'
      );
      create table shop_owner (email text primary key);
      create table time_prefs (
        user_id text primary key,
        week_start text not null default 'Monday',
        day_hours text not null default '8',
        week_hours text not null default '40',
        weekend_ot boolean not null default true,
        clock_style text not null default 'ampm'
      );
      create table time_shop_settings (
        shop_id text primary key,
        weekend_ot boolean not null default false
      );
      insert into employees (shop_id, user_id, name, email, role) values
        ('shop-a', 'owner-a', 'Ada', 'ada@shop.test', 'owner'),
        ('shop-a', 'other-a', 'Bea', 'bea@shop.test', 'admin'),
        ('shop-b', 'mail-owner', 'Cam', 'Cam@Shop.test', 'estimator'),
        ('shop-c', 'nobody', 'Dee', 'dee@shop.test', 'field');
      insert into shop_owner (email) values ('cam@shop.test');
      insert into time_prefs (user_id, week_start, day_hours, week_hours, weekend_ot, clock_style) values
        ('owner-a', 'Sunday', '7.5', '36', true, 'military'),
        ('other-a', 'Monday', '8', '40', true, 'ampm'),
        ('mail-owner', 'Monday', '9', '42', true, 'military');
      insert into time_shop_settings (shop_id, weekend_ot) values ('shop-a', false);
    `);
    await db.exec(migration);
    const rows = (await db.query(`select shop_id, week_start, day_hours, week_hours, weekend_ot, clock_style
      from time_shop_settings order by shop_id`)).rows as {
      shop_id: string;
      week_start: string;
      day_hours: string;
      week_hours: string;
      weekend_ot: boolean;
      clock_style: string;
    }[];
    const by = Object.fromEntries(rows.map((r) => [r.shop_id, r]));
    assert.equal(by["shop-a"].week_start, "Sunday");
    assert.equal(by["shop-a"].day_hours, "7.5");
    assert.equal(by["shop-a"].week_hours, "36");
    assert.equal(by["shop-a"].clock_style, "military");
    assert.equal(by["shop-a"].weekend_ot, false);
    assert.equal(by["shop-b"].week_start, "Monday");
    assert.equal(by["shop-b"].day_hours, "9");
    assert.equal(by["shop-b"].week_hours, "42");
    assert.equal(by["shop-b"].clock_style, "military");
    assert.equal(by["shop-b"].weekend_ot, false);
    assert.equal(by["shop-c"], undefined);
    const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query(text, params)).rows as T[];
    assert.deepEqual(await readShopTime(q, "shop-c"), {
      weekStart: "Monday",
      dayHours: "8",
      weekHours: "40",
      weekendOt: false,
      clockStyle: "ampm",
    });
  });
});
