import type { Sql } from "./db.ts";
import {
  diskBelongsToRow,
  diskItemModule,
  runBackfill,
  type BackfillCommit,
  type BackfillDisk,
  type BackfillItem,
  type BackfillReport,
} from "./module-file-backfill-core.ts";
import { moduleForDocument } from "./module-files.ts";
import { getModuleFile, putModuleFile, requireModuleVolume } from "./module-volume.ts";

/**
 * Admin tool. Not called from an upload. Moves receipt bytes out of Postgres
 * and copies under the attachment directory onto each module's volume.
 * Checksum is verified before the source is cleared. A second run is a no-op.
 */

export type BackfillResult = BackfillReport & { unlinked: string[] };

function asBuffer(data: unknown): Buffer | null {
  if (data == null) return null;
  if (Buffer.isBuffer(data)) return data.length ? data : null;
  if (data instanceof Uint8Array) return data.byteLength ? Buffer.from(data) : null;
  if (typeof data === "string") {
    if (!data) return null;
    if (data.startsWith("\\x")) {
      const buf = Buffer.from(data.slice(2), "hex");
      return buf.length ? buf : null;
    }
    return Buffer.from(data, "utf8");
  }
  return null;
}

async function hasTable(sql: Sql, name: string): Promise<boolean> {
  const rows = await sql.query<{ t: string | null }>(`select to_regclass($1)::text as t`, [`public.${name}`]);
  return Boolean(rows[0]?.t);
}

async function shopForUser(sql: Sql, userId: string): Promise<string> {
  if (!userId.trim()) return "";
  try {
    const rows = await sql.query<{ shop_id: string }>(
      `select shop_id from employees where user_id = $1 and coalesce(btrim(shop_id), '') <> '' order by id desc limit 1`,
      [userId],
    );
    return (rows[0]?.shop_id || "").trim();
  } catch {
    return "";
  }
}

async function collect(sql: Sql, diskNames: string[], limit: number): Promise<BackfillItem[]> {
  const items: BackfillItem[] = [];
  const claimed = new Set<string>();
  const room = () => items.length < limit;

  if (room() && (await hasTable(sql, "documents"))) {
    const rows = await sql.query<{
      id: number;
      shop_id: string | null;
      kind: string | null;
      file_data: unknown;
      storage_key: string | null;
      volume_key: string | null;
    }>(
      `select id, shop_id, kind, file_data, storage_key, volume_key
         from documents
        where file_data is not null
           or (coalesce(storage_key, '') <> '' and volume_key is null)
        order by id
        limit $1`,
      [limit],
    );
    for (const row of rows) {
      if (!room()) break;
      if (row.storage_key) claimed.add(row.storage_key);
      items.push({
        source: "documents",
        sourceKey: String(row.id),
        moduleId: moduleForDocument(row.kind),
        shopId: (row.shop_id || "").trim(),
        bytes: asBuffer(row.file_data),
        diskName: row.storage_key,
        volumeKey: row.volume_key,
      });
    }
  }

  if (room() && (await hasTable(sql, "attachments"))) {
    const rows = await sql.query<{
      id: number;
      user_id: string;
      data: unknown;
      storage_key: string | null;
      volume_key: string | null;
    }>(
      `select id, user_id, data, storage_key, volume_key
         from attachments
        where data is not null
           or (coalesce(storage_key, '') <> '' and volume_key is null)
        order by id
        limit $1`,
      [limit],
    );
    for (const row of rows) {
      if (!room()) break;
      if (row.storage_key) claimed.add(row.storage_key);
      items.push({
        source: "attachments",
        sourceKey: String(row.id),
        moduleId: "estimate",
        shopId: await shopForUser(sql, row.user_id),
        bytes: asBuffer(row.data),
        diskName: row.storage_key,
        volumeKey: row.volume_key,
      });
    }
  }

  if (room() && (await hasTable(sql, "ai_images"))) {
    await collectSealed(sql, items, limit, "ai_images");
  }
  if (room() && (await hasTable(sql, "ai_message_images"))) {
    await collectSealed(sql, items, limit, "ai_message_images");
  }

  if (room() && (await hasTable(sql, "recruit_file"))) {
    const rows = await sql.query<{ id: number; shop_id: string; data_enc: string | null; volume_key: string | null }>(
      `select id, shop_id, data_enc, volume_key
         from recruit_file
        where data_enc is not null and coalesce(volume_key, '') = ''
        order by id
        limit $1`,
      [limit],
    );
    for (const row of rows) {
      if (!room()) break;
      items.push({
        source: "recruit_file",
        sourceKey: String(row.id),
        moduleId: "recruit",
        shopId: row.shop_id,
        bytes: row.data_enc ? Buffer.from(row.data_enc, "utf8") : null,
        diskName: null,
        volumeKey: row.volume_key,
      });
    }
  }

  if (room() && (await hasTable(sql, "seeker_file"))) {
    const rows = await sql.query<{ id: number; seeker_id: string; data_enc: string | null; volume_key: string | null }>(
      `select id, seeker_id, data_enc, volume_key
         from seeker_file
        where data_enc is not null and coalesce(volume_key, '') = ''
        order by id
        limit $1`,
      [limit],
    );
    for (const row of rows) {
      if (!room()) break;
      items.push({
        source: "seeker_file",
        sourceKey: String(row.id),
        moduleId: "recruit",
        shopId: row.seeker_id,
        bytes: row.data_enc ? Buffer.from(row.data_enc, "utf8") : null,
        diskName: null,
        volumeKey: row.volume_key,
      });
    }
  }

  if (room() && (await hasTable(sql, "vault_files"))) {
    const rows = await sql.query<{ id: number; user_id: string; shop_id: string | null; data: unknown; volume_key: string | null }>(
      `select id, user_id, shop_id, data, volume_key
         from vault_files
        where data is not null and coalesce(volume_key, '') = ''
        order by id
        limit $1`,
      [limit],
    );
    for (const row of rows) {
      if (!room()) break;
      items.push({
        source: "vault_files",
        sourceKey: String(row.id),
        moduleId: "storage",
        shopId: (row.shop_id || "").trim() || (await shopForUser(sql, row.user_id)),
        bytes: asBuffer(row.data),
        diskName: null,
        volumeKey: row.volume_key,
      });
    }
  }

  if (room() && (await hasTable(sql, "shop_drops"))) {
    const rows = await sql.query<{ id: number; user_id: string; shop_id: string | null; cipher: unknown; volume_key: string | null }>(
      `select id, user_id, shop_id, cipher, volume_key
         from shop_drops
        where cipher is not null and coalesce(volume_key, '') = ''
        order by id
        limit $1`,
      [limit],
    );
    for (const row of rows) {
      if (!room()) break;
      items.push({
        source: "shop_drops",
        sourceKey: String(row.id),
        moduleId: "storage",
        shopId: (row.shop_id || "").trim() || (await shopForUser(sql, row.user_id)),
        bytes: asBuffer(row.cipher),
        diskName: null,
        volumeKey: row.volume_key,
      });
    }
  }

  const shopHint = items.find((item) => item.shopId.trim())?.shopId ?? "";
  for (const name of diskNames) {
    if (!room()) break;
    const base = name.split(/[/\\]/).pop() ?? name;
    if (diskBelongsToRow(base, claimed)) continue;
    const moduleId = diskItemModule(base);
    if (!moduleId) {
      items.push({
        source: "disk",
        sourceKey: base,
        moduleId: "expense",
        shopId: "",
        bytes: null,
        diskName: null,
        volumeKey: null,
        hold: "No database row and no exp- or bid- prefix. Left on the app host.",
      });
      continue;
    }
    items.push({
      source: "disk",
      sourceKey: base,
      moduleId,
      shopId: shopHint,
      bytes: null,
      diskName: base,
      volumeKey: null,
    });
  }
  return items.slice(0, limit);
}

async function seeAs(sql: Sql, shopId: string, userId: string): Promise<void> {
  if (!shopId.trim() || !userId.trim()) return;
  await sql.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
}

/** AI picture rows are forced to the row's own shop and user. Read each person, then the table. */
async function collectSealed(sql: Sql, items: BackfillItem[], limit: number, source: "ai_images" | "ai_message_images"): Promise<void> {
  const seen = new Set(items.filter((item) => item.source === source).map((item) => item.sourceKey));
  const room = () => items.length < limit;
  const people: { shop_id: string; user_id: string }[] = [{ shop_id: "", user_id: "" }];
  if (await hasTable(sql, "employees")) {
    const roster = await sql.query<{ shop_id: string; user_id: string }>(
      `select distinct shop_id, user_id from employees
        where coalesce(btrim(shop_id), '') <> '' and coalesce(btrim(user_id), '') <> ''`,
    );
    people.push(...roster);
  }
  for (const person of people) {
    if (!room()) return;
    if (person.shop_id) await seeAs(sql, person.shop_id, person.user_id);
    if (source === "ai_images") {
      const rows = await sql.query<{ id: string; shop_id: string; user_id: string; png_sealed: string | null; volume_key: string | null }>(
        `select id::text, shop_id, user_id, png_sealed, volume_key
           from ai_images
          where coalesce(png_sealed, '') <> '' and volume_key is null
          order by created_at
          limit $1`,
        [limit],
      );
      for (const row of rows) {
        if (!room() || seen.has(row.id)) continue;
        seen.add(row.id);
        items.push({
          source,
          sourceKey: row.id,
          moduleId: "local-ai",
          shopId: row.shop_id,
          userId: row.user_id,
          bytes: row.png_sealed ? Buffer.from(row.png_sealed, "utf8") : null,
          diskName: null,
          volumeKey: row.volume_key,
        });
      }
    } else {
      const rows = await sql.query<{ id: number; shop_id: string; user_id: string; bytes_sealed: string | null; volume_key: string | null }>(
        `select id, shop_id, user_id, bytes_sealed, volume_key
           from ai_message_images
          where coalesce(bytes_sealed, '') <> '' and volume_key is null
          order by id
          limit $1`,
        [limit],
      );
      for (const row of rows) {
        const key = String(row.id);
        if (!room() || seen.has(key)) continue;
        seen.add(key);
        items.push({
          source,
          sourceKey: key,
          moduleId: "local-ai",
          shopId: row.shop_id,
          userId: row.user_id,
          bytes: row.bytes_sealed ? Buffer.from(row.bytes_sealed, "utf8") : null,
          diskName: null,
          volumeKey: row.volume_key,
        });
      }
    }
  }
}

async function applyCommit(sql: Sql, commit: BackfillCommit): Promise<void> {
  if (commit.userId) await seeAs(sql, commit.shopId, commit.userId);
  const idNum = Number(commit.sourceKey);
  if (commit.source === "documents") {
    await sql.query(
      `update documents set file_data = null, storage_key = null, volume_id = $2, volume_key = $3, file_sha256 = $4 where id = $1`,
      [idNum, commit.volumeId, commit.volumeKey, commit.sha256],
    );
    return;
  }
  if (commit.source === "attachments") {
    await sql.query(
      `update attachments set data = null, storage_key = null, volume_id = $2, volume_key = $3, file_sha256 = $4 where id = $1`,
      [idNum, commit.volumeId, commit.volumeKey, commit.sha256],
    );
    return;
  }
  if (commit.source === "ai_images") {
    await sql.query(`update ai_images set png_sealed = '', volume_key = $2, file_sha256 = $3 where id = $1`, [
      commit.sourceKey,
      commit.volumeKey,
      commit.sha256,
    ]);
    return;
  }
  if (commit.source === "ai_message_images") {
    await sql.query(`update ai_message_images set bytes_sealed = '', volume_key = $2, file_sha256 = $3 where id = $1`, [
      idNum,
      commit.volumeKey,
      commit.sha256,
    ]);
    return;
  }
  if (commit.source === "recruit_file") {
    await sql.query(`update recruit_file set data_enc = null, storage = 'volume', volume_key = $2 where id = $1`, [
      idNum,
      commit.volumeKey,
    ]);
    return;
  }
  if (commit.source === "seeker_file") {
    await sql.query(`update seeker_file set data_enc = null, storage = 'volume', volume_key = $2 where id = $1`, [
      idNum,
      commit.volumeKey,
    ]);
    return;
  }
  if (commit.source === "vault_files") {
    await sql.query(`update vault_files set data = null, volume_id = $2, volume_key = $3, shop_id = $4 where id = $1`, [
      idNum,
      commit.volumeId,
      commit.volumeKey,
      commit.shopId,
    ]);
    return;
  }
  if (commit.source === "shop_drops") {
    await sql.query(`update shop_drops set cipher = null, volume_id = $2, volume_key = $3, shop_id = $4 where id = $1`, [
      idNum,
      commit.volumeId,
      commit.volumeKey,
      commit.shopId,
    ]);
    return;
  }
  if (commit.source === "disk") return;
  throw new Error(`Unknown backfill source ${commit.source}`);
}

async function noteLog(sql: Sql, userId: string, dryRun: boolean, commit: BackfillCommit | null, fail: { source: string; sourceKey: string; error: string } | null): Promise<void> {
  if (!(await hasTable(sql, "module_file_backfill_log"))) return;
  if (commit) {
    await sql.query(
      `insert into module_file_backfill_log (module_id, source, source_key, volume_id, volume_key, sha256, bytes, ok, dry_run, moved_by)
       values ($1, $2, $3, $4, $5, $6, 0, true, $7, $8)`,
      [commit.moduleId, commit.source, commit.sourceKey, commit.volumeId, commit.volumeKey, commit.sha256, dryRun, userId],
    );
    return;
  }
  if (fail) {
    await sql.query(
      `insert into module_file_backfill_log (module_id, source, source_key, ok, dry_run, error, moved_by)
       values ('', $1, $2, false, $3, $4, $5)`,
      [fail.source, fail.sourceKey, dryRun, fail.error.slice(0, 500), userId],
    );
  }
}

async function backfillOn(sql: Sql, opts: { dryRun: boolean; userId: string; limit?: number; disk?: BackfillDisk; diskNames?: string[] }): Promise<BackfillResult> {
  const limit = Math.min(opts.limit ?? 50, 200);
  const names = opts.diskNames ?? [];
  const items = await collect(sql, names, limit);
  const report = await runBackfill(items, {
    dryRun: opts.dryRun,
    disk: opts.disk,
    knownVolumeId: async (moduleId) => (await requireModuleVolume(sql, moduleId)).volumeId,
    host: {
      async put(moduleId, shopId, id, bytes) {
        const put = await putModuleFile(sql, { moduleId, shopId, bytes, id, scan: false });
        return { volumeId: put.volumeId };
      },
      async get(moduleId, shopId, volumeId, id) {
        const binding = volumeId ? volumeId : (await requireModuleVolume(sql, moduleId)).volumeId;
        try {
          return await getModuleFile(sql, {
            moduleId,
            volumeId: binding,
            shopId,
            callerShopId: shopId,
            id,
          });
        } catch (err) {
          if (err instanceof Error && /not on the volume/.test(err.message)) return null;
          throw err;
        }
      },
    },
  });
  const unlinked: string[] = [];
  if (!opts.dryRun) {
    for (const commit of report.commits) {
      await applyCommit(sql, commit);
      if (commit.diskName && opts.disk) {
        opts.disk.unlink(commit.diskName);
        unlinked.push(commit.diskName);
      }
      try {
        await noteLog(sql, opts.userId, false, commit, null);
      } catch {
        /* the move already checked out; a log row must not put the bytes back */
      }
    }
  }
  return { ...report, unlinked };
}

/** One connection so the AI shop setting stays for the read and the clear. */
export async function backfillModuleFiles(
  sql: Sql,
  opts: { dryRun: boolean; userId: string; limit?: number; disk?: BackfillDisk; diskNames?: string[] },
): Promise<BackfillResult> {
  const open = await sql.query<{ id: string | null }>(`select pg_current_xact_id_if_assigned()::text as id`);
  if (open[0]?.id) return backfillOn(sql, opts);
  await sql.query("begin");
  try {
    const result = await backfillOn(sql, opts);
    await sql.query("commit");
    return result;
  } catch (err) {
    await sql.query("rollback");
    throw err;
  }
}

