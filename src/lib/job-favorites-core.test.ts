import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HOME_LAYOUT_WRITE_SQL } from "./gamepad/store.ts";
import { parseJobFavorites, sortByFavorite, toggleJobFavorite } from "./job-favorites-core.ts";

describe("job favorites", () => {
  it("toggles, ignores junk, and sorts favorites first", () => {
    assert.deepEqual(parseJobFavorites(["2", 2, 0, -1, 3.5, 9]), [2, 9]);
    assert.deepEqual(toggleJobFavorite([2], 9, true), [9, 2]);
    assert.deepEqual(toggleJobFavorite([9, 2], 9, false), [2]);
    const rows = [{ id: 1, name: "a" }, { id: 9, name: "b" }, { id: 2, name: "c" }];
    assert.deepEqual(sortByFavorite(rows, [2, 9]).map((row) => row.id), [2, 9, 1]);
  });

  it("stays on the homepage preferences JSON and survives a layout save", async () => {
    const src = readFileSync(join(import.meta.dirname, "job-favorites.ts"), "utf8");
    assert.match(src, /authMiddleware/);
    assert.doesNotMatch(src, /create table|alter table/i);
    assert.match(HOME_LAYOUT_WRITE_SQL, /jobFavorites/);
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`create table user_home_prefs (
      user_id text primary key,
      layout jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now()
    )`);
    await db.query(
      `insert into user_home_prefs (user_id, layout) values ('ada', $1::jsonb)`,
      [JSON.stringify({ v: 2, widgets: [{ id: "weather", on: true }], jobFavorites: [4, 8] })],
    );
    await db.query(HOME_LAYOUT_WRITE_SQL, ["ada", JSON.stringify({ v: 2, widgets: [{ id: "clock", on: false }] })]);
    const again = JSON.parse((await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout);
    assert.equal(again.widgets[0].id, "clock");
    assert.deepEqual(again.jobFavorites, [4, 8]);
    await db.close();
  });
});
