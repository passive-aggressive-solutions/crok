import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql, type Sql } from "@/lib/db";
import { refreshOwners } from "@/lib/owner-store";
import { ownerEmails } from "@/lib/shop";
import { datasetAllowed } from "@/lib/storage-volume-jobs-core";
import { assertOwner } from "@/lib/storage-volume-jobs";
import {
  isFilesDataset,
  mountReportIsNew,
  mountRequestSentence,
  mountSentenceFor,
  pendingMounts,
  unmountedDatasets,
  type MountNote,
  type MountReportRow,
} from "@/lib/storage-volume-mounts-core";

const AGENT_USER = "volume-agent";

export type VolumeMountRow = {
  volumeId: number;
  name: string;
  dataset: string;
  pending: boolean;
};

const SENTENCE_SQL = `select user_id, sentence from shop_changes
  where sentence like 'Mount request for knox/crok/%'
     or sentence like 'Mounted knox/crok/%'
     or sentence like 'Not mounted knox/crok/%'
     or sentence like 'Mount failed knox/crok/%'
  order by id desc
  limit 200`;

async function mountNotes(sql: Sql): Promise<MountNote[]> {
  const rows = await sql.query<{ user_id: string; sentence: string }>(SENTENCE_SQL);
  return rows.map((r) => ({ userId: r.user_id, sentence: r.sentence }));
}

/** User ids whose email is a shop owner. A mount request counts only for one of these. */
async function ownerIds(sql: Sql): Promise<Set<string>> {
  await refreshOwners();
  const emails = ownerEmails();
  if (!emails.length) return new Set();
  const rows = await sql.query<{ id: string }>(
    `select id from "user" where lower(email) = any($1::text[])`,
    [emails],
  );
  return new Set(rows.map((r) => r.id));
}

export async function readMounts(sql: Sql): Promise<VolumeMountRow[]> {
  const notes = await mountNotes(sql);
  const pending = new Set(pendingMounts(notes, await ownerIds(sql)));
  const unmounted = new Set(unmountedDatasets(notes));
  const want = [...new Set([...pending, ...unmounted])];
  if (!want.length) return [];
  const vols = await sql.query<{ id: number; name: string; node: string; pool: string; dataset: string }>(
    `select id, name, node, pool, dataset from storage_volume where dataset = any($1::text[]) and status <> 'retired'`,
    [want],
  );
  return vols
    .filter((v) => isFilesDataset(v.dataset) && datasetAllowed(v.node, v.pool, v.dataset))
    .filter((v) => pending.has(v.dataset) || unmounted.has(v.dataset))
    .map((v) => ({ volumeId: v.id, name: v.name, dataset: v.dataset, pending: pending.has(v.dataset) }));
}

/** Datasets the owner has asked this node to mount. The agent polls this and runs `zfs mount`. */
export async function mountsForNode(node: string): Promise<string[]> {
  const sql = await getSql();
  const pending = pendingMounts(await mountNotes(sql), await ownerIds(sql));
  if (!pending.length) return [];
  const vols = await sql.query<{ node: string; pool: string; dataset: string }>(
    `select node, pool, dataset from storage_volume where node = $1 and dataset = any($2::text[]) and status <> 'retired'`,
    [node, pending],
  );
  return vols
    .filter((v) => isFilesDataset(v.dataset) && datasetAllowed(v.node, v.pool, v.dataset))
    .map((v) => v.dataset);
}

/** Record the agent's mount doctor. Unknown datasets are ignored. */
export async function saveMountReport(node: string, rows: MountReportRow[]) {
  const sql = await getSql();
  const vols = await sql.query<{ pool: string; dataset: string }>(
    `select pool, dataset from storage_volume where node = $1 and status <> 'retired'`,
    [node],
  );
  const known = new Set(
    vols.filter((v) => isFilesDataset(v.dataset) && datasetAllowed(node, v.pool, v.dataset)).map((v) => v.dataset),
  );
  const notes = await mountNotes(sql);
  let saved = 0;
  for (const row of rows) {
    if (!known.has(row.dataset)) continue;
    if (!mountReportIsNew(notes, row)) continue;
    const sentence = mountSentenceFor(row);
    if (row.attempted) {
      // noteChange keeps one copy of a sentence for 10 minutes. A Mount click after an
      // identical Mounted or Mount failed line would then stay pending, and the agent
      // would run zfs mount every minute. Write this attempt anyway so it is newer than
      // the request. The next poll does not ask again until the owner clicks.
      await sql.query(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [
        AGENT_USER,
        sentence,
      ]);
    } else {
      await noteChange(AGENT_USER, "company", sentence);
    }
    notes.unshift({ userId: AGENT_USER, sentence });
    saved++;
  }
  return { saved };
}

export const listVolumeMounts = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async (): Promise<VolumeMountRow[]> => readMounts(await getSql()));

/** Owner asks the volume agent to `zfs mount` one knox/crok/*-files dataset. No new job kind and no migration. */
export const requestVolumeMount = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ dataset: z.string().max(80) }))
  .handler(async ({ context, data }): Promise<VolumeMountRow[]> => {
    await assertOwner(context.userId);
    if (!isFilesDataset(data.dataset)) throw new Error("Only a knox/crok file dataset can be mounted from here.");
    const sql = await getSql();
    const rows = await sql.query<{ name: string; node: string; pool: string; dataset: string; status: string }>(
      `select name, node, pool, dataset, status from storage_volume where dataset = $1`,
      [data.dataset],
    );
    const v = rows.find((r) => datasetAllowed(r.node, r.pool, r.dataset));
    if (!v) throw new Error("CROK does not know that dataset.");
    if (v.status === "planned" || v.status === "retired") throw new Error("That dataset has not been created yet.");
    await noteChange(context.userId, "company", mountRequestSentence(v.dataset));
    return readMounts(sql);
  });
