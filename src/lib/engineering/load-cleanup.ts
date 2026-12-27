/**
 * Remove drawings tagged LOADTEST- with discipline loadtest.
 * A CLI on staging logs the delete. An app call spends a step-up grant first.
 */
import type { Sql } from "../db.ts";
import { requireMajorStepUp } from "../auth/mfa-methods-core.ts";
import { loadSeedDecision } from "./load-seed.ts";
import { LOADTEST_DISCIPLINE, LOADTEST_PREFIX } from "./load-tag.ts";

export const LOADTEST_CLEANUP_ACTION = "drawing.loadtest-cleanup" as const;

export type CleanupResult = { ok: true; drawings: number; files: number } | { ok: false; message: string };

export async function cleanupLoadtestDrawings(
  sql: Sql,
  opts: {
    shopId: string;
    userId: string;
    via: "cli" | "app";
    env?: Record<string, string | undefined>;
    grantId?: string;
    log?: (line: string) => void;
    removeVolume?: (volumeId: number, key: string) => Promise<void>;
  },
): Promise<CleanupResult> {
  const env = opts.env ?? process.env;
  const gate = loadSeedDecision(env);
  if (!gate.ok) return gate;
  const log = opts.log ?? (() => undefined);
  if (opts.via === "app") {
    await requireMajorStepUp(sql.query.bind(sql), opts.userId, LOADTEST_CLEANUP_ACTION, opts.grantId ?? "", env, "loadtest");
  } else {
    log(
      `loadtest cleanup via cli shop=${opts.shopId} user=${opts.userId} at=${new Date().toISOString()} (staging delete, no step-up grant)`,
    );
  }
  const rows = await sql.query<{
    id: string | number;
    volume_id: number | null;
    volume_key: string | null;
    plot_volume_id: number | null;
    plot_volume_key: string | null;
    preview_volume_id: number | null;
    preview_volume_key: string | null;
  }>(
    `select d.id, r.volume_id, r.volume_key, r.plot_volume_id, r.plot_volume_key, r.preview_volume_id, r.preview_volume_key
       from drawings d
       left join drawing_revisions r on r.drawing_id = d.id and r.shop_id = d.shop_id
      where d.shop_id = $1
        and d.drawing_number like $2
        and d.discipline = $3`,
    [opts.shopId, `${LOADTEST_PREFIX}%`, LOADTEST_DISCIPLINE],
  );
  const ids = [...new Set(rows.map((row) => String(row.id)))];
  const files: { volumeId: number; key: string }[] = [];
  for (const row of rows) {
    if (row.volume_id != null && row.volume_key) files.push({ volumeId: Number(row.volume_id), key: row.volume_key });
    if (row.plot_volume_id != null && row.plot_volume_key) files.push({ volumeId: Number(row.plot_volume_id), key: row.plot_volume_key });
    if (row.preview_volume_id != null && row.preview_volume_key) files.push({ volumeId: Number(row.preview_volume_id), key: row.preview_volume_key });
  }
  if (ids.length) {
    await sql.query(
      `delete from drawings where shop_id = $1 and drawing_number like $2 and discipline = $3`,
      [opts.shopId, `${LOADTEST_PREFIX}%`, LOADTEST_DISCIPLINE],
    );
  }
  await sql.query(
    `delete from field_jobs j
      where j.shop_id = $1
        and j.name like 'LOADTEST %'
        and not exists (
          select 1 from drawings d where d.field_job_id = j.id and d.shop_id = j.shop_id
        )`,
    [opts.shopId],
  );
  let removedFiles = 0;
  for (const file of files) {
    try {
      await opts.removeVolume?.(file.volumeId, file.key);
      removedFiles += 1;
    } catch (err) {
      log(`loadtest cleanup left a volume object (${err instanceof Error ? err.message : "delete failed"})`);
    }
  }
  log(`loadtest cleanup shop=${opts.shopId} user=${opts.userId} drawings=${ids.length} files=${removedFiles} via=${opts.via}`);
  return { ok: true, drawings: ids.length, files: removedFiles };
}
