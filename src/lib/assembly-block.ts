/**
 * Assembly block MISC. The catalog flag stays on standalone lines.
 * Applying a sheet plan spends the import step-up grant.
 */
import { randomUUID } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import { assertCanEditMiscFlag } from "@/lib/misc-flag";
import { inShopTransaction } from "@/lib/shop-tx";
import { ESTIMATING_MAX_BYTES } from "./estimating-workbook-core.ts";
import { BLOCK_MODES } from "./assembly-block-core.ts";
import { assertCanEditAssemblyBlocks } from "./assembly-block-edit.ts";
import {
  applyBlockPlan,
  cloneAssemblyBlock as cloneAssemblyBlockRow,
  createAssemblyBlock as createAssemblyBlockRow,
  setAssemblyBlockLock as setAssemblyBlockLockRow,
  setAssemblyBlockMode,
  updateAssemblyBlock as updateAssemblyBlockRow,
} from "./assembly-block-db.ts";
import { ASSEMBLY_BLOCK_PARSER_REVISION, type BlockPlan } from "./assembly-block-sheet.ts";
import {
  assemblyPreviewPlan,
  clearAssemblyBlockPreview,
  latestAssemblyBlockJob,
  readAssemblyBlockJob,
  resumeAssemblyBlockParse,
  startAssemblyBlockParse,
} from "./assembly-block-job.ts";

const CHUNK_CAP = 180;
const PREVIEW_BYTES = 1_500_000;

export const setAssemblyBlockMisc = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        blockId: z.number().int(),
        mode: z.enum(BLOCK_MODES),
        pct: z.number().min(0).max(1).nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    await setAssemblyBlockMode(query, {
      shopId,
      actorId: context.userId,
      blockId: data.blockId,
      mode: data.mode,
      pct: data.mode === "rate" ? data.pct : null,
    });
    return { ok: true as const };
  });

const blockName = z.string().trim().min(1).max(80);
const shopOrZero = z.enum(["shop", "zero"]);

export const createAssemblyBlock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ assemblyId: z.number().int(), name: blockName, mode: shopOrZero }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertCanEditAssemblyBlocks(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    const id = await createAssemblyBlockRow(query, {
      shopId,
      actorId: context.userId,
      assemblyId: data.assemblyId,
      name: data.name,
      mode: data.mode,
    });
    await noteChange(context.userId, "part", `{who} added block ${data.name.trim()} on an assembly.`);
    return { ok: true as const, id };
  });

export const cloneAssemblyBlock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ blockId: z.number().int() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanEditAssemblyBlocks(context.userId);
    const shopId = await shopIdFor(context.userId);
    return inShopTransaction(async (q) => {
      const id = await cloneAssemblyBlockRow(q, { shopId, actorId: context.userId, blockId: data.blockId });
      await noteChange(context.userId, "part", `{who} copied an assembly block.`);
      return { ok: true as const, id };
    });
  });

export const setAssemblyBlockLock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ blockId: z.number().int(), locked: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanEditAssemblyBlocks(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    await setAssemblyBlockLockRow(query, { shopId, blockId: data.blockId, locked: data.locked });
    await noteChange(
      context.userId,
      "part",
      data.locked ? `{who} locked an assembly block.` : `{who} unlocked an assembly block.`,
    );
    return { ok: true as const };
  });

export const updateAssemblyBlock = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        blockId: z.number().int(),
        name: blockName,
        mode: z.enum(BLOCK_MODES),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertCanEditAssemblyBlocks(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    await updateAssemblyBlockRow(query, {
      shopId,
      actorId: context.userId,
      blockId: data.blockId,
      name: data.name,
      mode: data.mode,
    });
    await noteChange(context.userId, "part", `{who} updated block ${data.name.trim()}.`);
    return { ok: true as const };
  });

export const startAssemblyBlockUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ filename: z.string().min(1).max(180), totalChunks: z.number().int().min(1).max(CHUNK_CAP) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    if (!data.filename.toLowerCase().endsWith(".xlsx")) throw new Error("Upload an .xlsx workbook.");
    if (data.totalChunks > Math.ceil(ESTIMATING_MAX_BYTES / 1_200_000)) throw new Error("That workbook is too large to import.");
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const id = randomUUID();
    await sql.query(`delete from assembly_block_uploads where shop_id = $1 and id = $2`, [shopId, id]);
    return { id, totalChunks: data.totalChunks, filename: data.filename, shopId };
  });

export const putAssemblyBlockChunk = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        seq: z.number().int().min(0).max(CHUNK_CAP - 1),
        total: z.number().int().min(1).max(CHUNK_CAP),
        filename: z.string().min(1).max(180),
        base64: z.string().min(1).max(2_000_000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    const bytes = new Uint8Array(Buffer.from(data.base64, "base64"));
    if (!bytes.byteLength || bytes.byteLength > PREVIEW_BYTES) throw new Error("That piece is too large.");
    const sql = await getSql();
    await sql.query(
      `insert into assembly_block_uploads (id, shop_id, seq, total, filename, bytes)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (id, seq) do update set bytes = excluded.bytes, total = excluded.total`,
      [data.id, shopId, data.seq, data.total, data.filename, bytes],
    );
    return { ok: true as const };
  });

export const finishAssemblyBlockUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    return startAssemblyBlockParse(query, shopId, context.userId, data.id);
  });

export const assemblyBlockJobStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    const job = await readAssemblyBlockJob(query, shopId, data.id);
    if (!job) throw new Error("That sheet preview was not found.");
    if (job.state === "running") resumeAssemblyBlockParse(query, shopId, context.userId, data.id);
    return job;
  });

export const latestAssemblyBlockPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    const job = await latestAssemblyBlockJob(query, shopId);
    if (job?.state === "running") resumeAssemblyBlockParse(query, shopId, context.userId, job.id);
    return job;
  });

export const discardAssemblyBlockPreview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const query = <T,>(text: string, params?: unknown[]) => sql.query<T>(text, params);
    await clearAssemblyBlockPreview(query, shopId, data.id);
    return { ok: true as const };
  });

export const applyAssemblyBlockPreview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().uuid(), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    await assertCanEditMiscFlag(context.userId);
    const shopId = await shopIdFor(context.userId);
    return inShopTransaction(async (q) => {
      const { value, proof } = await commitMajorStep(
        q,
        context.userId,
        "assembly.blocks",
        data.grantId ?? "",
        process.env,
        data.id,
        async () => {
          const rows = await q<{ plan: BlockPlan }>(
            `select plan from assembly_block_previews
              where id = $1 and shop_id = $2 and applied_at is null and status = 'ready'
                and (expires_at is null or expires_at > now())`,
            [data.id, shopId],
          );
          const plan = assemblyPreviewPlan(rows[0]?.plan);
          if (!plan || plan.revision !== ASSEMBLY_BLOCK_PARSER_REVISION) {
            throw new Error("Review the sheet again before applying it.");
          }
          const applied = await applyBlockPlan(q, shopId, context.userId, plan);
          await q(`update assembly_block_previews set applied_at = now() where id = $1`, [data.id]);
          return applied;
        },
      );
      return { ...value, proof };
    });
  });
