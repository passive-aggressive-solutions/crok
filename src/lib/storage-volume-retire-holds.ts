import type { Sql } from "./db.ts";
import { MODULE_REGISTRY, moduleTitle, normalizeModuleId } from "./modules.ts";
import { OPEN_JOB_STATUSES } from "./storage-volume-jobs-core.ts";
import { JOBS_FILES_DATASET, pluralCount, type VolumeHold } from "./storage-volume-retire-core.ts";

/** Tables that gain `volume_id` in 0144. Counted only when that column is already there. */
const VOLUME_ID_TABLES: { table: string; one: string }[] = [
  { table: "documents", one: "expense or bid file" },
  { table: "attachments", one: "attachment" },
  { table: "shop_files", one: "shelf file" },
  { table: "field_files", one: "job file" },
  { table: "vault_files", one: "vault file" },
  { table: "shop_drops", one: "sandbox drop" },
  { table: "knox_drops", one: "sandbox drop" },
  { table: "software_file", one: "software file" },
];

async function hasColumn(sql: Sql, table: string, column: string): Promise<boolean> {
  const rows = await sql.query<{ n: number }>(
    `select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = $1 and column_name = $2`,
    [table, column],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

async function hasTable(sql: Sql, table: string): Promise<boolean> {
  const rows = await sql.query<{ name: string | null }>(`select to_regclass($1) as name`, [`public.${table}`]);
  return rows[0]?.name != null && String(rows[0].name) !== "";
}

async function countOf(sql: Sql, text: string, params: unknown[]): Promise<number> {
  const rows = await sql.query<{ n: number }>(text, params);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Why a volume record cannot be retired. Empty means nothing mapped, no file rows, no open job.
 * File rows are `volume_id` when that column exists (0144), plus host copies on knox/crok/jobs-files
 * that predate it. This never looks at the host and never deletes anything.
 */
export async function volumeHolds(sql: Sql, volume: { id: number; dataset: string }): Promise<VolumeHold[]> {
  const holds: VolumeHold[] = [];
  const mapped = await sql.query<{ module_id: string }>(
    `select module_id from company_module_volume where volume_id = $1`,
    [volume.id],
  );
  for (const row of mapped) {
    const id = normalizeModuleId(row.module_id);
    const mod = MODULE_REGISTRY.find((m) => m.id === id);
    holds.push({ detail: `Mapped to ${mod ? moduleTitle(mod) : row.module_id}.` });
  }

  for (const spec of VOLUME_ID_TABLES) {
    if (!(await hasTable(sql, spec.table))) continue;
    if (!(await hasColumn(sql, spec.table, "volume_id"))) continue;
    const n = await countOf(sql, `select count(*)::int as n from ${spec.table} where volume_id = $1`, [volume.id]);
    if (n > 0) holds.push({ detail: `${pluralCount(n, spec.one)} point at this volume.` });
  }

  if (volume.dataset === JOBS_FILES_DATASET) {
    if ((await hasTable(sql, "shop_files")) && (await hasColumn(sql, "shop_files", "host_id"))) {
      const tagged = await hasColumn(sql, "shop_files", "volume_id");
      const n = await countOf(
        sql,
        `select count(*)::int as n from shop_files
          where host_id is not null and host_id <> ''${tagged ? " and volume_id is null" : ""}`,
        [],
      );
      if (n > 0) holds.push({ detail: `${pluralCount(n, "shelf file")} still stored on ${volume.dataset}.` });
    }
    if ((await hasTable(sql, "field_files")) && (await hasColumn(sql, "field_files", "body"))) {
      const tagged = await hasColumn(sql, "field_files", "volume_id");
      const n = await countOf(
        sql,
        `select count(*)::int as n from field_files
          where body like 'host:%'${tagged ? " and volume_id is null" : ""}`,
        [],
      );
      if (n > 0) holds.push({ detail: `${pluralCount(n, "job file")} still stored on ${volume.dataset}.` });
    }
  }

  if (await hasTable(sql, "storage_volume_job")) {
    const jobs = await sql.query<{ kind: string; status: string }>(
      `select kind, status from storage_volume_job where volume_id = $1 and status = any($2::text[]) order by id`,
      [volume.id, OPEN_JOB_STATUSES],
    );
    if (jobs.length) {
      const bits = jobs.slice(0, 3).map((j) => `${j.kind} ${j.status}`);
      const more = jobs.length > 3 ? ` and ${jobs.length - 3} more` : "";
      holds.push({ detail: `${pluralCount(jobs.length, "open volume job")} (${bits.join(", ")}${more}).` });
    }
  }
  return holds;
}
