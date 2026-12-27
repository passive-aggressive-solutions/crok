import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { dbSource, withTransaction, type Sql } from "@/lib/db";
import {
  ALLOCATE_INCREMENT_SQL,
  ESTIMATE_NUMBER_FORWARD,
  ESTIMATE_NUMBER_READ_ONLY,
  PLAIN_ESTIMATE_NUMBER_FORMAT,
  SAVE_ESTIMATE_NUMBER_SQL,
  canEditEstimateNumbers,
  estimateYear,
  formatEstimateNumber,
  assignWonJobNumberWith,
  inferShopEstimateFormat,
  inferShopJobFormat,
  nextSeqAfterSave,
  normalizeEstimateNumberDraft,
  type EstimateNumberDraft,
  type EstimateNumberFormat,
} from "@/lib/estimate-number-core";

export type NumberKind = "estimate" | "job";

type FormatRow = {
  prefix: string;
  pad_width: number;
  year_suffix: boolean;
  year_sep: string;
  year_first?: boolean;
  next_seq: number | string;
  allocated?: number | string;
};

const draftInput = z.object({
  prefix: z.string(),
  padWidth: z.number(),
  yearSuffix: z.boolean(),
  yearSep: z.string(),
  yearFirst: z.boolean(),
  nextSeq: z.number(),
  baselineSeq: z.number(),
});

function asBool(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1;
}

function asInt(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function stamp(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function rowFormat(row: FormatRow): EstimateNumberFormat {
  return {
    prefix: row.prefix ?? "",
    padWidth: asInt(row.pad_width) || PLAIN_ESTIMATE_NUMBER_FORMAT.padWidth,
    yearSuffix: asBool(row.year_suffix),
    yearSep: row.year_sep || "-",
    yearFirst: asBool(row.year_first),
  };
}

function rowDraft(row: FormatRow): EstimateNumberDraft {
  return { ...rowFormat(row), nextSeq: asInt(row.next_seq) };
}

/**
 * One shop's number-format rows.
 * Row security is forced, including for the table owner. The statements run
 * in one transaction with crok.shop_id and crok.user_id set locally, so a
 * pooled connection cannot keep the previous shop. An empty setting matches
 * no rows. On the preview database the settings are cleared before return.
 */
async function withShop<T>(shopId: string, userId: string, fn: (tx: Sql) => Promise<T>): Promise<T> {
  const shop = shopId.trim();
  const user = userId.trim();
  if (!shop) throw new Error("A shop is required for numbers.");
  return withTransaction(async (tx) => {
    const local = dbSource === "postgres";
    await tx.query(`select set_config('crok.shop_id', $1, $2), set_config('crok.user_id', $3, $2)`, [
      shop,
      local,
      user,
    ]);
    try {
      return await fn(tx);
    } finally {
      if (!local) {
        await tx.query(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
      }
    }
  });
}

async function readDraft(tx: Sql, shopId: string, kind: NumberKind): Promise<EstimateNumberDraft> {
  const rows = await tx.query<FormatRow>(
    `select prefix, pad_width, year_suffix, year_sep, year_first, next_seq
       from estimate_number_formats
      where shop_id = $1 and kind = $2`,
    [shopId, kind],
  );
  if (rows[0]) return rowDraft(rows[0]);
  if (kind === "job") {
    const jobs = await tx.query<{ number: string; created_at: unknown; id: number }>(
      `select number, created_at, id from field_jobs
        where coalesce(nullif(btrim(shop_id), ''), user_id) = $1`,
      [shopId],
    );
    const inferred = inferShopJobFormat(
      jobs.map((row) => ({ number: row.number, createdAt: stamp(row.created_at), id: asInt(row.id) })),
    );
    return { ...inferred.format, nextSeq: inferred.nextSeq };
  }
  const projects = await tx.query<{ number: string; created_at: unknown; id: number }>(
    `select coalesce(estimate_number, number) as number, created_at, id from projects where user_id = $1`,
    [shopId],
  );
  const inferred = inferShopEstimateFormat(
    projects.map((row) => ({ number: row.number, createdAt: stamp(row.created_at), id: asInt(row.id) })),
  );
  return { ...inferred.format, nextSeq: inferred.nextSeq };
}

async function takeNext(
  tx: Sql,
  shopId: string,
  kind: NumberKind,
): Promise<FormatRow | null> {
  const ensure = kind === "job" ? `select job_number_ensure($1)` : `select estimate_number_ensure($1)`;
  await tx.query(ensure, [shopId]);
  const rows = await tx.query<FormatRow>(ALLOCATE_INCREMENT_SQL, [shopId, kind]);
  return rows[0] ?? null;
}

/** The next number for this shop and kind. Inserts the shop row once, then takes one counter value. */
export async function allocateNumber(
  shopId: string,
  userId: string,
  year: number,
  kind: NumberKind,
  tx?: Sql,
): Promise<{ seq: number; number: string; format: EstimateNumberFormat }> {
  const taken = tx
    ? await (async () => {
        await tx.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
        return takeNext(tx, shopId, kind);
      })()
    : await withShop(shopId, userId, (conn) => takeNext(conn, shopId, kind));
  const label = kind === "job" ? "job" : "estimate";
  if (!taken) throw new Error(`Could not take the next ${label} number.`);
  const format = rowFormat(taken);
  const seq = asInt(taken.allocated);
  if (seq < 1) throw new Error(`Could not take the next ${label} number.`);
  return { seq, number: formatEstimateNumber(format, seq, year), format };
}

/** The next estimate number for this shop. */
export async function allocateEstimateNumber(
  shopId: string,
  userId: string,
  year: number,
): Promise<{ seq: number; number: string; format: EstimateNumberFormat }> {
  return allocateNumber(shopId, userId, year, "estimate");
}

/** The next job number for this shop. Existing job numbers are left alone. */
export async function allocateJobNumber(
  shopId: string,
  userId: string,
  year: number,
  tx?: Sql,
): Promise<{ seq: number; number: string; format: EstimateNumberFormat }> {
  return allocateNumber(shopId, userId, year, "job", tx);
}

export async function assignWonJobNumber(
  tx: Sql,
  shopId: string,
  userId: string,
  projectId: number,
  year: number,
): Promise<import("@/lib/estimate-number-core").WonAssignment> {
  await tx.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, userId]);
  return assignWonJobNumberWith(
    (text, params) => tx.query(text, params),
    () => allocateJobNumber(shopId, userId, year, tx),
    projectId,
    shopId,
  );
}

async function loadFormat(userId: string, kind: NumberKind): Promise<EstimateNumberDraft> {
  const shopId = await shopIdFor(userId);
  return withShop(shopId, userId, (tx) => readDraft(tx, shopId, kind));
}

async function saveFormat(
  userId: string,
  actorUserId: string,
  kind: NumberKind,
  data: z.infer<typeof draftInput>,
): Promise<EstimateNumberDraft> {
  const me = await shopAccessFor(userId);
  if (!canEditEstimateNumbers(me)) throw new Error(ESTIMATE_NUMBER_READ_ONLY);
  const normalized = normalizeEstimateNumberDraft(data);
  if (!normalized.ok) throw new Error(normalized.error);
  const shopId = await shopIdFor(userId);
  const draft = normalized.value;
  const ensure = kind === "job" ? `select job_number_ensure($1)` : `select estimate_number_ensure($1)`;
  const label = kind === "job" ? "job" : "estimate";
  const saved = await withShop(shopId, userId, async (tx) => {
    await tx.query(ensure, [shopId]);
    const rows = await tx.query<FormatRow>(SAVE_ESTIMATE_NUMBER_SQL, [
      shopId,
      kind,
      draft.prefix,
      draft.padWidth,
      draft.yearSuffix,
      draft.yearSep,
      draft.yearFirst,
      draft.nextSeq,
      Math.floor(data.baselineSeq),
    ]);
    if (rows[0]) return rowDraft(rows[0]);
    const still = await tx.query<{ next_seq: number | string }>(
      `select next_seq from estimate_number_formats where shop_id = $1 and kind = $2`,
      [shopId, kind],
    );
    if (!still[0]) throw new Error("Could not save the number format.");
    const forward = nextSeqAfterSave(asInt(still[0].next_seq), draft.nextSeq, Math.floor(data.baselineSeq));
    if (forward == null) throw new Error(ESTIMATE_NUMBER_FORWARD);
    throw new Error("Could not save the number format.");
  });
  await noteChange(
    actorUserId,
    label,
    `{who} set the ${label} number format. The next one is ${formatEstimateNumber(saved, saved.nextSeq, estimateYear())}.`,
  );
  return saved;
}

export const getEstimateNumberFormat = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<EstimateNumberDraft> => loadFormat(context.userId, "estimate"));

export const getJobNumberFormat = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<EstimateNumberDraft> => loadFormat(context.userId, "job"));

export const setEstimateNumberFormat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => draftInput.parse(input))
  .handler(async ({ context, data }): Promise<EstimateNumberDraft> =>
    saveFormat(context.userId, context.userId, "estimate", data),
  );

export const setJobNumberFormat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => draftInput.parse(input))
  .handler(async ({ context, data }): Promise<EstimateNumberDraft> =>
    saveFormat(context.userId, context.userId, "job", data),
  );
