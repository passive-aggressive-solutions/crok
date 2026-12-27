import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { HOME_LAYOUT_WRITE_SQL } from "./gamepad/store.ts";
import { SPLIT_PICKS_BUMP_SQL, SPLIT_WINDOWS_WRITE_SQL, parseSplitUsage, parseSplitWindowPlaces } from "./page-split-core.ts";

test("split pick server functions require sign-in", () => {
  const src = readFileSync(join(import.meta.dirname, "page-split-picks.ts"), "utf8");
  const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((match) => match[1]);
  assert.deepEqual(fns, ["getSplitPicks", "recordSplitPick", "getSplitWindows", "saveSplitWindows"]);
  for (const fn of fns) {
    const start = src.indexOf(`export const ${fn} = createServerFn`);
    const next = src.indexOf("export const ", start + 10);
    const body = src.slice(start, next < 0 ? undefined : next);
    assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
  }
});

test("split picks live on the homepage preferences JSON and survive a layout save", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`create table user_home_prefs (
    user_id text primary key,
    layout jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
  )`);
  const layout = JSON.stringify({ v: 2, widgets: [{ id: "weather", on: true }], settings: {} });
  const first = await db.query<{ picks: string }>(SPLIT_PICKS_BUMP_SQL, ["ada", layout, "estimate", 100]);
  assert.equal(parseSplitUsage(JSON.parse(first.rows[0]!.picks)).estimate?.count, 1);
  assert.equal(parseSplitUsage(JSON.parse(first.rows[0]!.picks)).estimate?.at, 100);
  const second = await db.query<{ picks: string }>(SPLIT_PICKS_BUMP_SQL, ["ada", layout, "estimate", 250]);
  const usage = parseSplitUsage(JSON.parse(second.rows[0]!.picks));
  assert.equal(usage.estimate?.count, 2);
  assert.equal(usage.estimate?.at, 250);
  const job = await db.query<{ picks: string }>(SPLIT_PICKS_BUMP_SQL, ["ada", layout, "job", 400]);
  const both = parseSplitUsage(JSON.parse(job.rows[0]!.picks));
  assert.equal(both.estimate?.count, 2);
  assert.equal(both.job?.count, 1);
  const stored = JSON.parse(
    (await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout,
  );
  assert.equal(stored.widgets[0].id, "weather");
  await db.query(
    `update user_home_prefs set layout = jsonb_set(layout, '{gamepad}', $1::jsonb, true)`,
    [JSON.stringify({ enabled: true, map: { activate: 5 } })],
  );
  const next = JSON.stringify({ v: 2, widgets: [{ id: "clock", on: false }], settings: {} });
  await db.query(HOME_LAYOUT_WRITE_SQL, ["ada", next]);
  const again = JSON.parse(
    (await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout,
  );
  assert.equal(again.widgets[0].id, "clock");
  assert.equal(again.gamepad.enabled, true);
  assert.equal(parseSplitUsage(again.splitPicks).estimate?.count, 2);
  assert.equal(parseSplitUsage(again.splitPicks).job?.at, 400);
  const places = JSON.stringify({
    job: { mode: "screen", label: "Dell U3223QE", left: 5120, top: 0, width: 2560, height: 1400, at: 10 },
  });
  await db.query(SPLIT_WINDOWS_WRITE_SQL, ["ada", next, places]);
  const withWindows = JSON.parse(
    (await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout,
  );
  assert.equal(withWindows.widgets[0].id, "clock");
  assert.equal(parseSplitWindowPlaces(withWindows).job?.label, "Dell U3223QE");
  const replaced = JSON.stringify({ v: 2, widgets: [{ id: "notes", on: true }], settings: {} });
  await db.query(HOME_LAYOUT_WRITE_SQL, ["ada", replaced]);
  const kept = JSON.parse(
    (await db.query<{ layout: string }>(`select layout::text as layout from user_home_prefs`)).rows[0]!.layout,
  );
  assert.equal(kept.widgets[0].id, "notes");
  assert.equal(parseSplitWindowPlaces(kept).job?.left, 5120);
  assert.equal(parseSplitUsage(kept.splitPicks).job?.at, 400);
  await db.close();
});
