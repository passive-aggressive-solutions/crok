import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { editorFor, friendly, viewerFor } from "@/lib/accounting";
import {
  commitImport,
  discardImport,
  FIELDS,
  IMPORT_KINDS,
  listImports,
  listImportTemplates,
  previewImport,
  saveImportTemplate,
  setImportMapping,
  SOURCE_FORMATS,
  stageImport,
  type SourceFormat,
} from "@/lib/accounting-import-core";
import { inShopTransaction } from "@/lib/shop-tx";

/**
 * Import server functions. Each is signed in (authMiddleware) and checks books rights on the
 * server (viewerFor / editorFor) before the core runs. Files arrive base64-encoded, up to 10 MB.
 */

const Id = z.number().int().positive();
const Kind = z.enum(IMPORT_KINDS);
const Format = z.enum(Object.keys(SOURCE_FORMATS) as [SourceFormat, ...SourceFormat[]]);

export const getImports = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { v, q } = await viewerFor(context.userId);
    const [batches, templates] = await Promise.all([listImports(q, v), listImportTemplates(q, v)]).catch(friendly);
    return { batches, templates, fields: FIELDS, formats: SOURCE_FORMATS, canEdit: v.canEdit };
  });

export const uploadImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      kind: Kind, filename: z.string().min(1).max(200), base64: z.string().max(14_500_000),
      sourceFormat: Format.optional(), templateId: Id.nullable().optional(), asOf: z.string().max(10).nullable().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    const bytes = new Uint8Array(Buffer.from(data.base64, "base64"));
    return { batchId: await stageImport(q, v, { ...data, bytes }).catch(friendly) };
  });

export const getImportPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await viewerFor(context.userId);
    return previewImport(q, v, data.batchId).catch(friendly);
  });

export const saveImportMapping = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ batchId: Id, mapping: z.record(z.string().max(40), z.number().int().min(0).max(500).nullable()), asOf: z.string().max(10).nullable().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await setImportMapping(q, v, data.batchId, data.mapping, data.asOf).catch(friendly);
    return { ok: true };
  });

export const saveImportMappingTemplate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, name: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    return { id: await saveImportTemplate(q, v, data).catch(friendly) };
  });

export const runImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ batchId: Id, skipErrors: z.boolean().optional(), grantId: z.string().max(80).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { v } = await editorFor(context.userId);
    const { value, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "accounting.import", data.grantId ?? "", process.env, String(data.batchId), () =>
        commitImport(q, v, data.batchId, { skipErrors: data.skipErrors }),
      ),
    ).catch(friendly);
    return { ...value, proof };
  });

export const discardImportBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const { v, q } = await editorFor(context.userId);
    await discardImport(q, v, data.batchId).catch(friendly);
    return { ok: true };
  });
