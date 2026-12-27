import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "./db.ts";
import { backfillModuleFiles } from "./module-file-backfill-run.ts";
import type { BackfillDisk } from "./module-file-backfill-core.ts";
import {
  FILE_MODULES,
  assertVolumeAssignable,
  databaseOnlyModuleIds,
  databaseOnlyMessage,
  moduleForShelf,
} from "./module-files.ts";
import { MODULE_REGISTRY } from "./modules.ts";
import {
  getModuleFile,
  installVolumeHost,
  keepVolumeFile,
  memoryVolumeHost,
  putDropSlice,
  putModuleFile,
  requireModuleVolume,
  volumeDropTarget,
  type VolumeHost,
} from "./module-volume.ts";
import { copyVerified, sha256Hex } from "./module-volume-core.ts";

const root = join(import.meta.dirname, "..", "..");

function source(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function body(path: string, symbol: string): string {
  const text = source(path);
  const start = text.search(new RegExp(`(?:export )?(?:async )?function ${symbol}\\b|export const ${symbol}\\b`));
  assert.ok(start >= 0, `${path} ${symbol}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/\nexport (?:async function|function|const|class|type|\{)/);
  return text.slice(start, next < 0 ? undefined : start + 1 + next);
}

function memorySql(db: { query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> }): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return sql;
}

async function seedVolume(sql: Sql, moduleId: string, dataset: string, status = "adopted"): Promise<number> {
  const name = dataset.split("/").pop() || moduleId;
  const rows = await sql.query<{ id: number }>(
    `insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, purpose, status, created_by)
     values ($1, 'node2', 'knox', $2, 10000000000, $3, 'files', $4, 'doug') returning id`,
    [name, dataset, `/srv/crok/${name}`, status],
  );
  await sql.query(`insert into company_module_volume (module_id, volume_id) values ($1, $2)`, [moduleId, rows[0].id]);
  return rows[0].id;
}

describe("module file volumes", () => {
  after(() => installVolumeHost(null));

  it("derives database-only modules from the registry minus the file writers", () => {
    const fileIds = FILE_MODULES.map((m) => m.moduleId);
    const dbIds = databaseOnlyModuleIds();
    assert.deepEqual(new Set([...fileIds, ...dbIds]), new Set(MODULE_REGISTRY.map((m) => m.id)));
    assert.equal(fileIds.length + dbIds.length, MODULE_REGISTRY.length);
    for (const spec of FILE_MODULES) assert.ok(MODULE_REGISTRY.some((m) => m.id === spec.moduleId), spec.moduleId);
    assert.deepEqual(
      FILE_MODULES.map((m) => m.datasetName),
      ["jobs-files", "estimate-files", "expense-files", "ai-files", "recruit-files", "storage-files", "software-files", "chat-files", "engineering-files"],
    );
    assert.equal(moduleForShelf({ fieldJobId: 4 }), "job");
    assert.equal(moduleForShelf({}), "estimate");
    assert.ok(!dbIds.includes("chat"));
    assert.ok(dbIds.includes("mail"));
    assert.ok(dbIds.includes("crm"));
    assert.ok(!dbIds.includes("job"));
  });

  it("every file writer calls the volume gate", () => {
    const gate = /requireModuleVolume|putModuleFile|volumeDropTarget|jobVolumeTarget|requireSealedStore|storeShopFile/;
    for (const spec of FILE_MODULES) {
      for (const writer of spec.writers) {
        const chunk = body(writer.file, writer.symbol);
        if (writer.symbol === "handleCareersRequest") {
          assert.match(chunk, /handleApply/);
          assert.match(source(writer.file), /putModuleFile/);
          continue;
        }
        assert.match(chunk, gate, `${writer.file} ${writer.symbol}`);
      }
    }
    const shelf = body("src/lib/shelf.ts", "storeShopFile");
    assert.match(shelf, /putModuleFile/);
    assert.match(shelf, /moduleForShelf/);
    assert.match(body("src/lib/field-jobs.ts", "jobVolumeTarget"), /volumeDropTarget/);
    assert.match(body("src/lib/module-volume.ts", "requireModuleVolume"), /status <> 'retired'/);
    assert.match(body("src/lib/storage-volumes.ts", "setModuleVolumes"), /status <> 'retired'/);
    assert.match(source("src/components/module-storage.tsx"), /withoutRetired\(volumes\)/);
    assert.match(source("src/lib/storage-volumes.ts"), /assertVolumeAssignable/);
    assert.equal(existsSync(join(root, "src/lib/module-file-backfill.ts")), false);
    assert.equal(existsSync(join(root, "src/lib/job-file-move.ts")), false);
    assert.equal(existsSync(join(root, "src/components/job-file-move.tsx")), false);
    const volumes = source("src/components/module-storage.tsx");
    assert.doesNotMatch(volumes, /JobFileMovePanel|runModuleFileBackfill|data-testid="module-file-backfill"|data-testid="job-file-move"|Move files onto module volumes/);
    assert.match(body("src/lib/shelf.ts", "storeShopFile"), /null,\$5/);
    assert.doesNotMatch(body("src/lib/ingest.ts", "saveExpenseBuffer"), /fileData:/);
    assert.doesNotMatch(body("src/lib/ingest.ts", "queueBidBuffer"), /fileData:/);
    assert.match(body("src/lib/field-jobs.ts", "addJobFilePiece"), /, null, /);
    assert.doesNotMatch(source("src/lib/module-file-backfill-run.ts"), /ai_audit|ai_access|ai_image_usage/);
    assert.throws(() => assertVolumeAssignable("time"), new RegExp(databaseOnlyMessage("time").slice(0, 24)));
  });

  it("routes each module onto its own dataset and refuses a missing or unready volume", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
    `);
    const sql = memorySql(db);
    const host = memoryVolumeHost();
    installVolumeHost(host);
    await assert.rejects(() => requireModuleVolume(sql, "estimate"), /knox\/crok\/estimate-files/);
    assert.equal(host.store.size, 0);
    await seedVolume(sql, "estimate", "knox/crok/estimate-files", "planned");
    await assert.rejects(() => putModuleFile(sql, { moduleId: "estimate", shopId: "shop-a", bytes: Buffer.from("nope") }), /planned/);
    assert.equal(host.store.size, 0);
    await db.exec(`update storage_volume set status = 'adopted' where dataset = 'knox/crok/estimate-files'`);
    await seedVolume(sql, "job", "knox/crok/jobs-files", "ready");
    const estimate = await putModuleFile(sql, { moduleId: "estimate", shopId: "shop-a", bytes: Buffer.from("bid") });
    const job = await putModuleFile(sql, { moduleId: "job", shopId: "shop-a", bytes: Buffer.from("plan") });
    assert.notEqual(estimate.dataset, job.dataset);
    assert.equal(estimate.dataset, "knox/crok/estimate-files");
    assert.equal(job.dataset, "knox/crok/jobs-files");
    const keys = [...host.store.keys()];
    assert.ok(keys.some((key) => key.startsWith("knox/crok/estimate-files\0shop-a\0")));
    assert.ok(keys.some((key) => key.startsWith("knox/crok/jobs-files\0shop-a\0")));
    let reads = 0;
    const counting: VolumeHost = {
      async put(target, id, bytes) {
        await host.put(target, id, bytes);
      },
      async get(target, id) {
        reads += 1;
        return host.get(target, id);
      },
    };
    installVolumeHost(counting);
    await assert.rejects(
      () =>
        getModuleFile(sql, {
          moduleId: "estimate",
          volumeId: estimate.volumeId,
          shopId: "shop-a",
          callerShopId: "shop-b",
          id: estimate.id,
        }),
      /another shop/,
    );
    assert.equal(reads, 0);
    const same = await getModuleFile(sql, {
      moduleId: "estimate",
      volumeId: estimate.volumeId,
      shopId: "shop-a",
      callerShopId: "shop-a",
      id: estimate.id,
    });
    assert.equal(same.toString(), "bid");
    const crossed = await getModuleFile(sql, {
      moduleId: "job",
      volumeId: job.volumeId,
      shopId: "shop-a",
      callerShopId: "shop-b",
      id: job.id,
      bypass: true,
    });
    assert.equal(crossed.toString(), "plan");

    await db.exec(`update storage_volume set status = 'retired' where dataset = 'knox/crok/estimate-files'`);
    const before = host.store.size;
    await assert.rejects(
      () => putModuleFile(sql, { moduleId: "estimate", shopId: "shop-a", bytes: Buffer.from("after-retire") }),
      /no volume assigned/,
    );
    assert.equal(host.store.size, before);
    const still = await putModuleFile(sql, { moduleId: "job", shopId: "shop-a", bytes: Buffer.from("still-live") });
    assert.equal(still.dataset, "knox/crok/jobs-files");
  });

  it("backfill is idempotent, dry-run is a no-op, and a bad copy leaves the source", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
      create table documents (
        id serial primary key, user_id text not null, shop_id text not null default '', kind text,
        filename text not null, status text not null default 'queued', file_data bytea, storage_key text,
        volume_id int, volume_key text, file_sha256 text
      );
    `);
    const sql = memorySql(db);
    const host = memoryVolumeHost();
    installVolumeHost(host);
    await seedVolume(sql, "expense", "knox/crok/expense-files");
    await seedVolume(sql, "estimate", "knox/crok/estimate-files");
    const receipt = Buffer.from("receipt-bytes");
    await db.query(
      `insert into documents (user_id, shop_id, kind, filename, file_data, storage_key) values ('doug', 'shop-a', 'expense', 'lowes.jpg', $1, 'exp-1')`,
      [receipt],
    );
    const files = new Map<string, Buffer>([
      ["exp-1", receipt],
      ["exp-orphan", Buffer.from("loose")],
      ["notes.txt", Buffer.from("leave me")],
    ]);
    const disk: BackfillDisk = {
      read: (name) => files.get(name) ?? null,
      unlink: (name) => {
        files.delete(name);
      },
    };
    const names = [...files.keys()];
    const dry = await backfillModuleFiles(sql, { dryRun: true, userId: "doug", disk, diskNames: names, limit: 20 });
    assert.ok(dry.moved >= 1);
    assert.equal(dry.unlinked.length, 0);
    assert.equal(host.store.size, 0);
    assert.equal(files.has("exp-1"), true);
    assert.equal(files.has("notes.txt"), true);
    const still = await sql.query<{ n: number }>(`select octet_length(file_data)::int as n from documents`);
    assert.ok(Number(still[0].n) > 0);
    const live = await backfillModuleFiles(sql, { dryRun: false, userId: "doug", disk, diskNames: names, limit: 20 });
    assert.ok(live.moved >= 1);
    assert.ok(live.unlinked.includes("exp-1"));
    assert.equal(files.has("notes.txt"), true);
    const moved = await sql.query<{ file_data: Uint8Array | null; volume_key: string; file_sha256: string; shop_id: string }>(
      `select file_data, volume_key, file_sha256, shop_id from documents`,
    );
    assert.equal(moved[0].file_data, null);
    assert.equal(moved[0].file_sha256, sha256Hex(receipt));
    const back = await getModuleFile(sql, {
      moduleId: "expense",
      volumeId: (await requireModuleVolume(sql, "expense")).volumeId,
      shopId: moved[0].shop_id,
      callerShopId: moved[0].shop_id,
      id: moved[0].volume_key,
    });
    assert.equal(copyVerified(receipt, back), true);
    const again = await backfillModuleFiles(sql, { dryRun: false, userId: "doug", disk, diskNames: [...files.keys()], limit: 20 });
    assert.equal(again.moved, 0);

    await db.query(
      `insert into documents (user_id, shop_id, kind, filename, file_data) values ('doug', 'shop-a', 'expense', 'again.jpg', $1)`,
      [Buffer.from("second")],
    );
    const lying: VolumeHost = {
      async put() {},
      async get() {
        return Buffer.from("different");
      },
    };
    installVolumeHost(lying);
    const missed = await backfillModuleFiles(sql, { dryRun: false, userId: "doug", limit: 20 });
    assert.ok(missed.failed >= 1);
    assert.match(missed.errors.join(" "), /left in place|did not match/);
    const kept = await sql.query<{ n: number }>(`select count(*)::int as n from documents where filename = 'again.jpg' and file_data is not null`);
    assert.equal(kept[0].n, 1);
  });

  it("keeps a staged upload before a row points at it, and never leaves a swept file as an empty object", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
    `);
    const sql = memorySql(db);
    const host = memoryVolumeHost();
    installVolumeHost(host);
    const volumeId = await seedVolume(sql, "engineering", "knox/crok/engineering-files");
    const dayLater = Math.floor(Date.now() / 1000) + 2 * 24 * 3600;

    const whole = await putModuleFile(sql, { moduleId: "engineering", shopId: "shop-a", bytes: Buffer.from("AC1032whole") });
    assert.equal(host.sidecarOf({ dataset: whole.dataset, shopId: "shop-a" }, whole.id), undefined);

    const target = await volumeDropTarget(sql, "engineering", "shop-a");
    const bytes = Buffer.from("AC1032staged-drawing");
    await putDropSlice(target, "drawstagedkept", bytes, 0);
    await putDropSlice(target, "drawstagedlost", bytes, 0);
    assert.equal(host.sidecarOf(target, "drawstagedkept"), undefined);

    await keepVolumeFile(sql, { moduleId: "engineering", volumeId, shopId: "shop-a", id: "drawstagedkept", bytes });
    assert.equal(host.sidecarOf(target, "drawstagedkept"), undefined);
    host.plantSidecar(target, "drawstagedlost", "1700000000");
    host.sweep(dayLater);
    assert.deepEqual(await host.get(target, "drawstagedkept"), bytes);
    assert.deepEqual(await host.get(target, "drawstagedlost"), bytes);
    assert.deepEqual(await host.get(target, whole.id), Buffer.from("AC1032whole"));

    // An explicit delete, not a sweep, removes the staged object. Keeping what is gone fails
    // and does not leave an empty object behind.
    await host.delete!(target, "drawstagedlost");
    await assert.rejects(
      () => keepVolumeFile(sql, { moduleId: "engineering", volumeId, shopId: "shop-a", id: "drawstagedlost", bytes }),
      /no longer on the volume/,
    );
    assert.equal(await host.get(target, "drawstagedlost"), null);
    installVolumeHost(null);
  });

  it("writes no time limit on staged pieces or kept files", () => {
    for (const path of ["src/lib/engineering/store.ts", "src/lib/engineering/add-batch.ts", "src/lib/engineering/import-run.ts"]) {
      const text = source(path);
      assert.doesNotMatch(text, /24 \* 60 \* 60/, `${path} has no bare 24h expiry`);
      assert.doesNotMatch(text, /7 \* 24 \* 60 \* 60/, `${path} has no 7-day zip expiry`);
      assert.doesNotMatch(text, /stagedUploadExpiry|permanentExpiry/, `${path} does not set a default expiry`);
    }
    assert.match(body("src/lib/engineering/store.ts", "acceptDrawingBytes"), /if \(opts\.staged\) \{[\s\S]*?keepVolumeFile\(/);
    assert.match(body("src/lib/module-volume.ts", "putModuleFile"), /putDrop\(/);
    assert.match(source("src/lib/module-volume.ts"), /expiryRequestHeaders\(noExpiry\(\)\)/);
    assert.match(source("src/lib/engineering/import-run.ts"), /import-committed/);
    assert.match(source("src/lib/engineering/import-run.ts"), /import-cancelled/);
  });
});
