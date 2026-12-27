/**
 * Weekend OT is a shop switch, off unless an owner or admin turns it on.
 * Personal time prefs cannot write it. The shop time form is the only writer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { WEEKEND_OT_FORBIDDEN, assertWeekendOtChange, canEditWeekendOt, readShopWeekendOt } from "./time-weekend.ts";
import type { Query } from "./approvals-settings.ts";

describe("who may change Weekend OT", () => {
  it("allows an owner or admin, and refuses everyone else", () => {
    assert.equal(canEditWeekendOt({ role: "field" }), false);
    assert.equal(canEditWeekendOt({ role: "estimator" }), false);
    assert.equal(canEditWeekendOt({ role: "accounting" }), false);
    assert.equal(canEditWeekendOt({ role: "Accounting team" }), false);
    assert.equal(canEditWeekendOt({ role: "" }), false);
    assert.equal(canEditWeekendOt({ role: "developer" }), false);
    assert.equal(canEditWeekendOt({ role: "admin" }), true);
    assert.equal(canEditWeekendOt({ role: "owner" }), true);
    assert.equal(canEditWeekendOt({ role: "field", isOwner: true }), true);
  });
});

describe("shop Weekend OT is enforced", () => {
  it("starts off, and saveTimePrefs rejects anyone who is not an owner or admin", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`create table time_shop_settings (shop_id text primary key, weekend_ot boolean not null default false)`);
    const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query(text, params)).rows as T[];
    assert.equal(await readShopWeekendOt(q, "shop"), false);
    await assertWeekendOtChange(q, { role: "field" }, "shop", false);
    await assert.rejects(() => assertWeekendOtChange(q, { role: "field" }, "shop", true), new RegExp(WEEKEND_OT_FORBIDDEN));
    await assert.rejects(() => assertWeekendOtChange(q, { role: "accounting" }, "shop", true), /owner or admin/);
    assert.equal(await readShopWeekendOt(q, "shop"), false);
    await assertWeekendOtChange(q, { role: "admin" }, "shop", true);
    assert.equal(await readShopWeekendOt(q, "shop"), true);
    await assert.rejects(() => assertWeekendOtChange(q, { role: "estimator" }, "shop", false), /owner or admin/);
    await assertWeekendOtChange(q, { role: "field", isOwner: true }, "shop", false);
    assert.equal(await readShopWeekendOt(q, "shop"), false);
  });

  it("personal prefs do not write the shop switch, and the shop form checks the role first", () => {
    const src = readFileSync(join(import.meta.dirname, "time.ts"), "utf8");
    const save = src.slice(src.indexOf("export const saveTimePrefs"), src.indexOf("/** Recode one entry"));
    assert.doesNotMatch(save, /assertWeekendOtChange/);
    assert.doesNotMatch(save, /weekendOt/);
    assert.doesNotMatch(save, /clock_style/);
    assert.doesNotMatch(save, /week_start/);
    assert.doesNotMatch(src, /weekend_ot = excluded\.weekend_ot/);
    assert.match(src, /readShopTime\(/);
    assert.match(src, /writeShopTime\(/);
    assert.doesNotMatch(src, /weekend_ot boolean not null default true/);
    const shopTable = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0082_time_shop_weekend.sql"), "utf8");
    const shopDefault = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0084_weekend_ot_default_off.sql"), "utf8");
    assert.match(shopTable, /weekend_ot boolean not null default false/);
    assert.match(shopDefault, /set default false/);
    const shop = readFileSync(join(import.meta.dirname, "time-shop.ts"), "utf8");
    const write = shop.slice(shop.indexOf("export async function writeShopTime"));
    assert.match(write, /if \(!canEditShopTime\(me\)\) throw new Error\(SHOP_TIME_FORBIDDEN\)/);
    assert.match(write, /assertWeekendOtChange\(/);
  });
});
