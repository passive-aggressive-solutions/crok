import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { commitMajorStep, type MajorProof } from "@/lib/auth/mfa-methods-core";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { assertOwner } from "@/lib/storage-volume-jobs";
import { volumeHolds } from "@/lib/storage-volume-retire-holds";
import {
  datasetStaysWarning,
  restoreSentence,
  retireRefusal,
  retireSentence,
  statusBeforeRetire,
  type RestorableStatus,
} from "@/lib/storage-volume-retire-core";

export type RetiredVolume = {
  id: number;
  name: string;
  dataset: string;
  node: string;
  pool: string;
  warning: string;
};

export const listRetiredVolumes = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async (): Promise<RetiredVolume[]> => {
    const sql = await getSql();
    const rows = await sql.query<{ id: number; name: string; dataset: string; node: string; pool: string }>(
      `select id, name, dataset, node, pool from storage_volume where status = 'retired' order by name`,
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), warning: datasetStaysWarning(r.dataset) }));
  });

/** Owner only. Marks the record retired. Does not destroy a dataset or any file. */
export const retireVolume = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ volumeId: z.number().int().positive(), reason: z.string().max(200), grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }): Promise<{ ok: true; proof: MajorProof | null }> => {
    await assertOwner(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ id: number; name: string; dataset: string; status: string }>(
      `select id, name, dataset, status from storage_volume where id = $1`,
      [data.volumeId],
    );
    const v = rows[0];
    if (!v) throw new Error("That volume no longer exists.");
    const was = v.status as RestorableStatus;
    const sentence = retireSentence(v.name, v.dataset, was, data.reason);
    const holds = await volumeHolds(sql, { id: Number(v.id), dataset: v.dataset });
    const refusal = retireRefusal(holds);
    if (refusal) throw new Error(refusal);
    const { proof } = await inShopTransaction(async (q) =>
      commitMajorStep(q, context.userId, "volume.retire", data.grantId ?? "", process.env, String(data.volumeId), async () => {
        const updated = await q<{ id: number }>(
          `update storage_volume set status = 'retired' where id = $1 and status = $2 returning id`,
          [v.id, was],
        );
        if (!updated.length) throw new Error("That volume changed. Refresh and try again.");
        await q(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [context.userId, sentence]);
        return { ok: true as const };
      }),
    );
    return { ok: true, proof };
  });

/** Owner only. Puts the record back to the status it had when it was retired. */
export const restoreVolume = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ volumeId: z.number().int().positive(), grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }): Promise<{ ok: true; proof: MajorProof | null }> => {
    await assertOwner(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ id: number; name: string; dataset: string; status: string }>(
      `select id, name, dataset, status from storage_volume where id = $1`,
      [data.volumeId],
    );
    const v = rows[0];
    if (!v) throw new Error("That volume no longer exists.");
    if (v.status !== "retired") throw new Error("That volume is not retired.");
    const notes = await sql.query<{ sentence: string }>(
      `select sentence from shop_changes
        where sentence like $1
        order by id desc
        limit 20`,
      [`Retired volume ${v.name} (${v.dataset}).%`],
    );
    const status = notes.map((n) => statusBeforeRetire(n.sentence, v.name, v.dataset)).find((s) => s != null);
    if (!status) throw new Error("CROK does not know which status to restore. The retire line is missing.");
    const sentence = restoreSentence(v.name, v.dataset, status);
    const { proof } = await inShopTransaction(async (q) =>
      commitMajorStep(q, context.userId, "volume.restore", data.grantId ?? "", process.env, String(data.volumeId), async () => {
        const updated = await q<{ id: number }>(
          `update storage_volume set status = $2 where id = $1 and status = 'retired' returning id`,
          [v.id, status],
        );
        if (!updated.length) throw new Error("That volume changed. Refresh and try again.");
        await q(`insert into shop_changes (user_id, kind, sentence) values ($1, 'company', $2)`, [context.userId, sentence]);
        return { ok: true as const };
      }),
    );
    return { ok: true, proof };
  });
