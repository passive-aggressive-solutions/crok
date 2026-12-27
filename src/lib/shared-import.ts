import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { AcctError } from "@/lib/accounting-core";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { getSql, type Sql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { FileScanError, requireCleanUpload } from "@/lib/file-scan";
import {
  commitShared,
  discardShared,
  listShared,
  listSharedLog,
  previewShared,
  saveSharedTemplate,
  setSharedMapping,
  stageShared,
  undoShared,
} from "@/lib/shared-import-core";
import {
  SHARED_FIELDS,
  SHARED_FORMATS,
  SHARED_KIND_LABEL,
  SHARED_KINDS,
  assertImportAdmin,
  plainImportError,
  type ImportActor,
} from "@/lib/shared-import-meta";

/**
 * Shared import server functions. Each one is signed in and checks Owner or Admin
 * on the server before the core runs.
 */

const Id = z.number().int().positive();
const Kind = z.enum(SHARED_KINDS);
const Format = z.enum(Object.keys(SHARED_FORMATS) as [keyof typeof SHARED_FORMATS, ...(keyof typeof SHARED_FORMATS)[]]);

function friendly(err: unknown): never {
  if (err instanceof AcctError) throw new Error(err.message);
  const plain = plainImportError(err);
  if (plain) throw plain;
  throw err;
}

async function actorFor(userId: string): Promise<ImportActor> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const actor: ImportActor = { userId, shopId, role: me.role, isOwner: me.isOwner };
  assertImportAdmin(actor);
  return actor;
}

function qOf(sql: Sql) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

const Options = z.object({
  fieldJobId: Id.nullable().optional(),
  jobNumber: z.string().max(40).nullable().optional(),
  templateName: z.string().max(80).nullable().optional(),
  projectNumber: z.string().max(40).nullable().optional(),
  recruitJob: z.string().max(120).nullable().optional(),
});

export const getSharedImports = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const sql = await getSql();
    const q = qOf(sql);
    const [batches, log] = await Promise.all([listShared(q, actor), listSharedLog(q, actor)]).catch(friendly);
    return { batches, log, fields: SHARED_FIELDS, formats: SHARED_FORMATS, kinds: SHARED_KIND_LABEL };
  });

export const uploadSharedImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      kind: Kind,
      filename: z.string().min(1).max(200),
      base64: z.string().max(14_500_000),
      sourceFormat: Format.optional(),
      templateId: Id.nullable().optional(),
      options: Options.optional(),
      attachmentName: z.string().max(200).optional(),
      attachmentBase64: z.string().max(14_000_000).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    const bytes = new Uint8Array(Buffer.from(data.base64, "base64"));
    const attachment = data.attachmentBase64
      ? { filename: data.attachmentName || "files.zip", bytes: new Uint8Array(Buffer.from(data.attachmentBase64, "base64")) }
      : null;
    await requireCleanUpload(bytes);
    if (attachment) await requireCleanUpload(attachment.bytes);
    const scan = async (file: Uint8Array, _filename: string) => {
      try {
        await requireCleanUpload(file);
        return "clean" as const;
      } catch (err) {
        return err instanceof FileScanError && err.kind === "infected" ? ("infected" as const) : ("error" as const);
      }
    };
    return {
      batchId: await stageShared(qOf(sql), actor, {
        kind: data.kind,
        filename: data.filename,
        bytes,
        sourceFormat: data.sourceFormat,
        templateId: data.templateId,
        options: data.options,
        attachment,
        scan,
      }).catch(friendly),
    };
  });

export const getSharedImportPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    return previewShared(qOf(sql), actor, data.batchId).catch(friendly);
  });

export const saveSharedImportMapping = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      batchId: Id,
      mapping: z.record(z.string().max(40), z.number().int().min(0).max(500).nullable()),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    await setSharedMapping(qOf(sql), actor, data.batchId, data.mapping).catch(friendly);
    return { ok: true };
  });

export const saveSharedImportTemplate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, name: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    return { id: await saveSharedTemplate(qOf(sql), actor, data).catch(friendly) };
  });

export const runSharedImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const { value, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "shared.import", data.grantId ?? "", process.env, String(data.batchId), () =>
        commitShared(q, actor, data.batchId, { inTx: true }),
      ),
    ).catch(friendly);
    return { ...value, proof };
  });

export const undoSharedImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const { proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "shared.undo", data.grantId ?? "", process.env, String(data.batchId), () =>
        undoShared(q, actor, data.batchId, { inTx: true }),
      ),
    ).catch(friendly);
    return { ok: true as const, proof };
  });

export const discardSharedImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const sql = await getSql();
    await discardShared(qOf(sql), actor, data.batchId).catch(friendly);
    return { ok: true };
  });
