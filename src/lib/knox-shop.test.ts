/**
 * Cross-tenant Knox drops. An uploader in another shop must not read or list
 * our drop, and must not replace it. A missing id, an expired id, a non-uploader
 * reading someone else's drop, another shop's id, and the owner seen from
 * another shop all answer "That drop expired or is gone." The person who
 * stored the drop may read it when that user is in the caller's shop.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Query } from "./accounting-core.ts";
import { DONE_STAGE, SCAN_STAGE, SEAL_STAGE, UPLOAD_STAGE, formatScanDuration, scanElapsedLabel } from "./knox-scan-progress.ts";
import {
  KNOX_NOT_FOUND,
  knoxHostReadError,
  assertOwnKnoxDrop,
  knoxSweepLog,
  listKnoxDropIds,
  requireReadableKnoxDrop,
  sweepExpiredKnoxRows,
  upsertKnoxDrop,
  type KnoxScope,
} from "./knox-shop.ts";

const adaUp = (): KnoxScope => ({ userId: "ada", users: ["ada", "cam", "shop-a"], uploader: true, bypass: false });
const beaUp = (): KnoxScope => ({ userId: "bea", users: ["bea", "shop-b"], uploader: true, bypass: false });
const adaOwn = (): KnoxScope => ({ userId: "ada", users: ["ada", "cam", "shop-a"], uploader: false, bypass: false });
const dev = (): KnoxScope => ({ userId: "dev", users: ["dev"], uploader: false, bypass: true });

let q: Query;

async function rejected(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

describe("knox drops stay in the uploader's shop", { concurrency: 1 }, () => {
  before(async () => {
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table knox_drops (
        id text primary key,
        user_id text not null,
        label text not null,
        size int not null default 0,
        days int not null default 7,
        expires_at timestamptz not null,
        created_at timestamptz not null default now(),
        volume_id int,
        shop_id text
      );
    `);
    await q(
      `insert into knox_drops (id, user_id, label, size, days, expires_at) values
        ('oursdrop1', 'ada', 'Our panel', 10, 7, now() + interval '2 days'),
        ('matedrop1', 'cam', 'Mate sketch', 11, 7, now() + interval '2 days'),
        ('theirdrop', 'bea', 'Their panel', 12, 7, now() + interval '2 days'),
        ('olddrop01', 'ada', 'Gone', 1, 1, now() - interval '1 day')`,
    );
  });

  it("lists an uploader's shop drops and hides the other shop", async () => {
    const mine = (await listKnoxDropIds(q, adaUp(), false)).map((r) => r.id).sort();
    assert.deepEqual(mine, ["matedrop1", "oursdrop1"]);
    const other = (await listKnoxDropIds(q, beaUp(), false)).map((r) => r.id);
    assert.deepEqual(other, ["theirdrop"]);
    const own = (await listKnoxDropIds(q, adaOwn(), true)).map((r) => r.id);
    assert.deepEqual(own, ["oursdrop1"]);
    const all = (await listKnoxDropIds(q, dev(), false)).map((r) => r.id).sort();
    assert.deepEqual(all, ["matedrop1", "oursdrop1", "theirdrop"]);
  });

  it("reads a shop drop and refuses another shop, a stranger, and a missing id the same way", async () => {
    await requireReadableKnoxDrop(q, adaUp(), "oursdrop1");
    await requireReadableKnoxDrop(q, adaUp(), "matedrop1");
    await requireReadableKnoxDrop(q, adaOwn(), "oursdrop1");
    const missing = await rejected(requireReadableKnoxDrop(q, adaUp(), "missing01"));
    const foreign = await rejected(requireReadableKnoxDrop(q, adaUp(), "theirdrop"));
    const fromThem = await rejected(requireReadableKnoxDrop(q, beaUp(), "oursdrop1"));
    const expired = await rejected(requireReadableKnoxDrop(q, adaUp(), "olddrop01"));
    const notUploader = await rejected(requireReadableKnoxDrop(q, adaOwn(), "matedrop1"));
    const crossShopOwner = await rejected(
      requireReadableKnoxDrop(q, { userId: "ada", users: ["bea", "shop-b"], uploader: false, bypass: false }, "oursdrop1"),
    );
    const crossShopUploader = await rejected(
      requireReadableKnoxDrop(q, { userId: "ada", users: ["bea", "shop-b"], uploader: true, bypass: false }, "oursdrop1"),
    );
    assert.equal(missing, KNOX_NOT_FOUND);
    assert.equal(foreign, missing);
    assert.equal(fromThem, missing);
    assert.equal(expired, missing);
    assert.equal(notUploader, missing);
    assert.equal(crossShopOwner, missing);
    assert.equal(crossShopUploader, missing);
    await requireReadableKnoxDrop(q, dev(), "theirdrop");
  });

  it("refuses to replace another shop's drop", async () => {
    const refused = await rejected(assertOwnKnoxDrop(q, "theirdrop", "ada"));
    assert.equal(refused, KNOX_NOT_FOUND);
    const clash = await rejected(
      upsertKnoxDrop(q, { id: "theirdrop", userId: "ada", label: "Stolen", size: 9, days: 1 }),
    );
    assert.equal(clash, KNOX_NOT_FOUND);
    const kept = await q<{ label: string; user_id: string }>(`select label, user_id from knox_drops where id = 'theirdrop'`);
    assert.equal(kept[0].label, "Their panel");
    assert.equal(kept[0].user_id, "bea");
    await assertOwnKnoxDrop(q, "oursdrop1", "ada");
    await upsertKnoxDrop(q, { id: "oursdrop1", userId: "ada", label: "Our panel rev", size: 10, days: 3 });
    const mine = await q<{ label: string }>(`select label from knox_drops where id = 'oursdrop1'`);
    assert.equal(mine[0].label, "Our panel rev");
  });

  it("the drop server functions use the audience helpers before the host", () => {
    const src = readFileSync(join(import.meta.dirname, "knox-drop.ts"), "utf8");
    assert.match(src, /knoxListFilter/);
    assert.match(src, /requireReadableKnoxDrop/);
    const put = src.slice(src.indexOf("export const putKnoxDrop"), src.indexOf("export const readKnoxDrop"));
    assert.ok(put.indexOf("assertOwnKnoxDrop") < put.indexOf("putChunk"));
    const read = src.slice(src.indexOf("export const readKnoxDrop"), src.indexOf("export const readKnoxDropAt"));
    assert.ok(read.indexOf("requireReadableKnoxDrop") < read.indexOf("fetch("));
    const slice = src.slice(src.indexOf("export const readKnoxDropAt"), src.indexOf("export const removeKnoxDrop"));
    assert.ok(slice.indexOf("requireReadableKnoxDrop") < slice.indexOf("fetch("));
    assert.doesNotMatch(src, /Drop is for the Uploaders group/);
    assert.match(read, /knoxHostReadError\(res\.status\)/);
    assert.match(slice, /knoxHostReadError\(res\.status\)/);
    assert.equal(knoxHostReadError(404), "That drop expired and was deleted.");
    assert.equal(knoxHostReadError(410), "That drop expired and was deleted.");
    assert.equal(knoxHostReadError(200), null);
    assert.equal(knoxHostReadError(500), "Knox refused the read (500).");
  });

  it("deletes the host object before the row, retries a failed host delete, and logs counts only", async () => {
    await q(
      `insert into knox_drops (id, user_id, label, size, days, expires_at, volume_id, shop_id) values
        ('swept0001', 'ada', 'Panel schedule', 4, 1, now() - interval '2 hours', 3, 'shop-a'),
        ('stuck0001', 'ada', 'Keep me', 4, 1, now() - interval '1 hour', null, null),
        ('live00001', 'ada', 'Still here', 4, 7, now() + interval '2 days', null, null),
        ('bad id!!', 'ada', 'Unsafe', 1, 1, now() - interval '1 hour', null, null)`,
    );
    const seen: string[] = [];
    const first = await sweepExpiredKnoxRows(q, async (row) => {
      const present = await q<{ id: string }>(`select id from knox_drops where id = $1`, [row.id]);
      assert.equal(present.length, 1, row.id);
      seen.push(row.id);
      if (row.id === "stuck0001") return false;
      if (row.id === "swept0001") {
        await q(`update knox_drops set expires_at = now() + interval '1 day' where id = 'renew0001'`);
      }
      return true;
    });
    assert.deepEqual(seen.filter((id) => id === "swept0001" || id === "stuck0001").sort(), ["stuck0001", "swept0001"]);
    assert.equal(seen.includes("bad id!!"), false);
    assert.equal(seen.includes("live00001"), false);
    assert.ok(first.removed.includes("swept0001"));
    assert.ok(first.removed.includes("olddrop01"));
    assert.ok(first.removed.includes("bad id!!"));
    assert.equal(first.removed.includes("stuck0001"), false);
    assert.equal(first.removed.includes("live00001"), false);
    assert.equal(first.kept, 1);
    const stuck = await q<{ label: string }>(`select label from knox_drops where id = 'stuck0001'`);
    assert.equal(stuck[0].label, "Keep me");
    const live = await q<{ id: string }>(`select id from knox_drops where id = 'live00001'`);
    assert.equal(live.length, 1);
    await q(
      `insert into knox_drops (id, user_id, label, size, days, expires_at) values
        ('renew0001', 'ada', 'Renewed', 4, 1, now() - interval '1 hour')`,
    );
    await sweepExpiredKnoxRows(q, async (row) => {
      if (row.id === "renew0001") {
        await q(`update knox_drops set expires_at = now() + interval '3 days' where id = 'renew0001'`);
      }
      return row.id !== "stuck0001";
    });
    const renewed = await q<{ id: string }>(`select id from knox_drops where id = 'renew0001'`);
    assert.equal(renewed.length, 1);
    const again = await sweepExpiredKnoxRows(q, async (row) => {
      assert.equal(row.id, "stuck0001");
      return true;
    });
    assert.deepEqual(again.removed, ["stuck0001"]);
    assert.equal(again.kept, 0);
    const third = await sweepExpiredKnoxRows(q, async () => {
      throw new Error("no expired rows");
    });
    assert.deepEqual(third, { removed: [], kept: 0 });
    const line = knoxSweepLog({ removed: ["swept0001"], kept: 1 });
    assert.equal(line, "[knox-sweep] removed 1; left 1");
    assert.doesNotMatch(line, /Panel schedule|Keep me|password|files\.crok|UTC/);
    const root = join(import.meta.dirname, "..", "..");
    assert.equal(existsSync(join(root, "src/lib/sandbox.ts")), false);
    assert.equal(existsSync(join(root, "src/routes/api/sandbox-file.ts")), false);
    const drop = readFileSync(join(import.meta.dirname, "knox-drop.ts"), "utf8");
    assert.match(drop, /sweepExpiredKnoxRows/);
    assert.match(drop, /scanPlainFile/);
    assert.doesNotMatch(drop, /requireCleanResponse/);
    assert.doesNotMatch(drop, /scanAndRecordKnoxDrop/);
    const route = readFileSync(join(root, "src/routes/api/knox-sweep.ts"), "utf8");
    assert.match(route, /authorizeRoute\(request, \{ cronSecret: process\.env\.CRON_SECRET \}\)/);
    assert.match(route, /knoxSweepLog/);
    assert.doesNotMatch(route, /base64|label|password/);
    const worker = readFileSync(join(root, "scripts/crok-worker.mjs"), "utf8");
    assert.match(worker, /40 3 \* \* \* sweep_knox_drops/);
    const tasks = readFileSync(join(root, "scripts/job-tasks.mjs"), "utf8");
    const task = tasks.slice(tasks.indexOf("export async function sweep_knox_drops"), tasks.indexOf("const tasks"));
    assert.match(task, /\/api\/knox-sweep/);
    assert.doesNotMatch(task, /console\.log\([^)]*CRON_SECRET/);
    assert.doesNotMatch(task, /label|base64/);
    const timer = readFileSync(join(root, "packaging/systemd/crok-cron-knox-sweep.timer"), "utf8");
    assert.match(timer, /OnCalendar=\*-\*-\* 03:40:00 UTC/);
    assert.match(timer, /crok-cron@knox-sweep\.service/);
    assert.match(readFileSync(join(root, "packaging/bin/crok"), "utf8"), /usage: crok cron price-cutover\|pid-step\|telemetry-prune\|recruit-scan\|seeker-sweep\|knox-sweep/);
    assert.match(readFileSync(join(root, "packaging/debian/postinst"), "utf8"), /crok-cron-knox-sweep\.timer/);
    assert.match(readFileSync(join(root, "packaging/debian/prerm"), "utf8"), /crok-cron-knox-sweep\.timer/);
    const card = readFileSync(join(root, "src/components/drop-card.tsx"), "utf8");
    const run = readFileSync(join(root, "src/lib/knox-drop-run.ts"), "utf8");
    const scanSrc = readFileSync(join(root, "src/lib/knox-scan.ts"), "utf8");
    assert.match(card, /role="tablist"/);
    assert.match(card, /overflow-y-auto/);
    assert.match(card, /formatDropExpiry/);
    assert.match(card, /runKnoxDrop/);
    assert.match(card, /scanKnoxPlain/);
    assert.match(card, /finishKnoxDrop/);
    assert.match(run, /UPLOAD_STAGE/);
    assert.match(run, /scanElapsedLabel/);
    assert.match(run, /formatScanDuration/);
    assert.match(run, /SEAL_STAGE/);
    const flow = run.slice(run.indexOf("export async function runKnoxDrop"));
    assert.ok(flow.indexOf("scanElapsedLabel") < flow.indexOf("SEAL_STAGE"));
    assert.ok(flow.indexOf("args.scanChunk") < flow.indexOf("SEAL_STAGE"));
    assert.ok(flow.indexOf("SEAL_STAGE") < flow.indexOf("UPLOAD_STAGE"));
    assert.ok(flow.indexOf("UPLOAD_STAGE") < flow.indexOf("formatScanDuration"));
    assert.ok(flow.indexOf("SEAL_STAGE") < flow.indexOf("args.putChunk"));
    assert.doesNotMatch(card, /timeZone|America\/New_York|\bUTC\b/);
    assert.match(readFileSync(join(root, "src/routes/storage.tsx"), "utf8"), /AppShell fill/);
    assert.match(drop, /export const finishKnoxDrop/);
    assert.match(scanSrc, /requireCleanStream/);
    const finish = drop.slice(drop.indexOf("export const finishKnoxDrop"));
    assert.ok(finish.indexOf("consumeKnoxScanTicket") < finish.indexOf("upsertKnoxDrop"));
    assert.ok(finish.indexOf("method: \"DELETE\"") < finish.indexOf("upsertKnoxDrop"));
    const plain = scanSrc.slice(scanSrc.indexOf("export async function writeKnoxScanChunk"), scanSrc.indexOf("export async function commitScannedKnoxDrop"));
    assert.ok(plain.indexOf("await scan(") < plain.indexOf("issueKnoxScanTicket"));
    assert.ok(plain.lastIndexOf("finally") > plain.indexOf("await scan("));
    assert.ok(plain.lastIndexOf("destroySpool") > plain.indexOf("await scan("));
  });
});

describe("sandbox scan meter", () => {
  it("names the stages and the scan time in seconds", () => {
    assert.equal(UPLOAD_STAGE, "Uploading");
    assert.equal(SCAN_STAGE, "Scanning for viruses");
    assert.equal(SEAL_STAGE, "Sealing");
    assert.equal(DONE_STAGE, "Done");
    assert.equal(formatScanDuration(4200), "Scanned in 4.2 s");
    assert.equal(formatScanDuration(10000), "Scanned in 10 s");
    assert.equal(scanElapsedLabel(1200), "Scanning for viruses · 1.2 s");
    assert.doesNotMatch(formatScanDuration(4200), /UTC/);
  });
});
