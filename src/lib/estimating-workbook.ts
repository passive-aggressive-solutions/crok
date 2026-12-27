import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import type { Query } from "@/lib/accounting-core";
import { assertMajorGrantReady, commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { inShopTransaction } from "@/lib/shop-tx";
import { authMiddleware } from "@/lib/auth/middleware";
import { assemblyConflictOf, committingPreview, NAMED_CATALOGS, previewJson, previewLogLine, previewPage, type PartPreviewFilter } from "@/lib/estimating-workbook-core";
import { isEstimatingPreviewBusy, previewBusyStatus } from "@/lib/estimating-preview-cache";
import { dbSource, getSql, withTransaction, type Sql } from "@/lib/db";
import { isClientAbort } from "@/lib/client-abort";
import { assertImportAdmin, plainImportError, type ImportActor } from "@/lib/shared-import-meta";

/**
 * Owner/Admin server functions for the estimating workbook import.
 * The workbook never leaves the shop server. These functions do not call a model
 * and do not write the file name, a tab name, or a cell into the log.
 */

const Id = z.number().int().positive();
const Sheet = z.number().int().min(0).max(1999).nullable();
const Col = z.string().regex(/^[A-Z]{1,3}$/);
const Kind = z.enum(["rate", "percent", "multiplier"]);

const Mapping = z.object({
  preferredSheet: Sheet,
  fallbackSheet: Sheet,
  summarySheet: Sheet,
  ratesSheet: Sheet,
  customerSheet: Sheet,
  customerId: z.string().uuid().nullable(),
  priceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  fallbackColumns: z.object({
    manufacturer: Col,
    partNumber: Col,
    description: Col,
    priceDate: Col,
    supplier: Col,
    price: Col,
    hours: Col,
  }),
  customerPartColumn: Col,
  customerHeaderRow: z.number().int().min(1).max(20),
  rateKinds: z.record(z.string().regex(/^\d{1,2}$/), Kind),
  unresolved: z.record(z.string().min(1).max(120), z.enum(["skip", "create"])),
  lineBlockLimit: z.number().int().min(195).max(2000),
  assemblyPartConflict: z.enum(["promote", "stop", "skip"]).optional(),
  catalogs: z.array(z.object({
    name: z.enum(NAMED_CATALOGS),
    sheet: Sheet,
  })).max(3),
  sheetNames: z.object({
    preferred: z.string().max(80).optional(),
    fallback: z.string().max(80).optional(),
    summary: z.string().max(80).optional(),
    rates: z.string().max(80).optional(),
    customer: z.string().max(80).optional(),
    catalogs: z.object({
      PARTLIST: z.string().max(80).optional(),
      SpecialPricing: z.string().max(80).optional(),
      "GVOSS All Templates": z.string().max(80).optional(),
    }).optional(),
  }),
});

function friendly(err: unknown): never {
  if (isClientAbort(err)) throw err;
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

function qOf(sql: Sql): Query {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params);
}

/** One chunk, one transaction, on the shop's Postgres. Preview PGLite runs the function as-is. */
async function chunkTx<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  if (dbSource === "postgres") return withTransaction((sql) => fn(qOf(sql)));
  return fn(qOf(await getSql()));
}

export const getEstimatingDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { listEstimating } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    return listEstimating(qOf(sql), actor).catch(friendly);
  });

export const startEstimatingUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      filename: z.string().min(1).max(180),
      totalChunks: z.number().int().min(1).max(180),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { fileExt } = await import("./estimating-workbook-read.ts");
    const { estimatingSecret } = await import("./estimating-workbook-seal.ts");
    const { startEstimatingUpload: start } = await import("./estimating-workbook-run.ts");
    const ext = fileExt(data.filename);
    if (!ext) throw new Error("Could not read that workbook.");
    const sql = await getSql();
    return start(qOf(sql), actor, {
      filename: data.filename,
      ext,
      totalChunks: data.totalChunks,
      secret: estimatingSecret(),
    }).catch(friendly);
  });

export const putEstimatingChunk = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.string().min(4).max(80),
      seq: z.number().int().min(0).max(179),
      base64: z.string().min(1).max(2_000_000),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { putEstimatingChunk: put } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    const bytes = new Uint8Array(Buffer.from(data.base64, "base64"));
    await put(qOf(sql), actor, { id: data.id, seq: data.seq, bytes }).catch(friendly);
    return { ok: true };
  });

export const finishEstimatingUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(4).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { estimatingSecret } = await import("./estimating-workbook-seal.ts");
    const { finishEstimatingUpload: finish } = await import("./estimating-workbook-run.ts");
    const secret = estimatingSecret();
    const sql = await getSql();
    try {
      return await finish(qOf(sql), chunkTx, actor, data.id, secret);
    } catch (err) {
      if (isClientAbort(err)) return { id: data.id };
      friendly(err);
    }
  });

export const estimatingUploadStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(4).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { estimatingUploadStatus: status } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    return status(qOf(sql), actor, data.id).catch(friendly);
  });

export const clearEstimatingUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.string().min(4).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { clearEstimatingUpload: clear } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    const result = await clear(qOf(sql), actor, data.id).catch(friendly);
    return { ok: true, chunks: result.chunks };
  });

const PreviewTab = z.enum(["Sheets", "Parts", "Assemblies", "Unresolved", "Rates", "Customer prices", "Reconciliation"]);

export const getEstimatingPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      batchId: Id,
      tab: PreviewTab.optional(),
      page: z.number().int().min(0).max(500).optional(),
      query: z.string().max(80).optional(),
      partFilter: z.enum(["priced", "duplicates", "missing"]).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const started = Date.now();
    const tab = data.tab ?? "Sheets";
    const page = data.page ?? 0;
    const ref = `WB-${data.batchId}-${tab.replace(/\s+/g, "-")}-p${page + 1}`;
    const log = (status: string, bytes?: number) => {
      console.log(previewLogLine({ batchId: data.batchId, tab, page, status, ms: Date.now() - started, ref, bytes }));
    };
    try {
      const actor = await actorFor(context.userId).catch(friendly);
      const { estimatingSecret } = await import("./estimating-workbook-seal.ts");
      const { previewForScreen } = await import("./estimating-workbook-run.ts");
      const sql = await getSql();
      const { preview, review } = await previewForScreen(qOf(sql), actor, data.batchId, estimatingSecret()).catch(friendly);
      const filter: PartPreviewFilter = data.partFilter ?? "priced";
      if (preview.status === "committing") {
        const quiet = committingPreview({
          batchId: data.batchId,
          tab,
          page,
          query: data.query ?? "",
          partFilter: filter,
          createdAt: preview.createdAt,
          fileName: preview.fileName,
        });
        log("committing", 0);
        return quiet;
      }
      const paged = review ? previewPage(review, tab, page, data.query ?? "", filter) : null;
      const body = {
        batchId: preview.batchId,
        status: preview.status,
        createdAt: preview.createdAt,
        fileName: preview.fileName,
        needsReupload: preview.needsReupload,
        tab,
        query: paged?.query ?? "",
        partFilter: filter,
        view: preview.needsReupload || !paged ? null : paged.view,
        page: paged?.page ?? 0,
        pageCount: preview.needsReupload || !paged ? 1 : paged.pageCount,
        pageSize: paged?.pageSize ?? 100,
        matchCount: paged?.matchCount ?? 0,
        customers: preview.customers.map((row) => ({ id: row.id, name: row.name.slice(0, 120) })).slice(0, 100),
        templates: preview.templates.map((row) => ({ id: row.id, name: row.name.slice(0, 80) })).slice(0, 100),
        ref,
      };
      const packed = previewJson(body, ref);
      log(preview.needsReupload ? "reupload" : "ok", packed.bytes);
      return JSON.parse(packed.json) as typeof body;
    } catch (err) {
      if (isEstimatingPreviewBusy(err)) {
        const busy = previewBusyStatus();
        try {
          const { setResponseHeader, setResponseStatus } = await import("@tanstack/react-start/server");
          setResponseStatus(busy.status);
          setResponseHeader("Retry-After", busy.retryAfter);
          setResponseHeader("Cache-Control", "no-store");
        } catch {
          // The library test calls this outside a request.
        }
        log("busy");
        throw new Error(err.message);
      }
      const tooLarge = err instanceof Error && err.message.includes("too large");
      log(isClientAbort(err) ? "aborted" : tooLarge ? "too_large" : "error");
      throw isClientAbort(err) ? err : friendly(err);
    }
  });

export const saveEstimatingMapping = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      batchId: Id,
      mapping: Mapping,
      templateName: z.string().max(80).nullable(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { estimatingSecret } = await import("./estimating-workbook-seal.ts");
    const { saveEstimatingMapping: save } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    await save(
      qOf(sql),
      actor,
      data.batchId,
      { ...data.mapping, assemblyPartConflict: assemblyConflictOf(data.mapping.assemblyPartConflict) },
      data.templateName,
      estimatingSecret(),
    ).catch(friendly);
    return { ok: true };
  });

export const commitEstimatingImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { estimatingSecret } = await import("./estimating-workbook-seal.ts");
    const { commitEstimating } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    await assertMajorGrantReady(qOf(sql), context.userId, "workbook.import", data.grantId ?? "", process.env, String(data.batchId)).catch(friendly);
    const { importWorkerRequested, workbookCommitRoute } = await import("./import-worker-core.ts");
    const { enqueueWorkbookCommit, workerPulseSeen, workbookCommitStatus } = await import("./import-worker.ts");
    if (importWorkerRequested(process.env.CROK_IMPORT_WORKER)) {
      const fresh = await workerPulseSeen(qOf(sql)).catch(() => false);
      if (workbookCommitRoute(true, fresh) === "worker") {
        const status = await workbookCommitStatus(qOf(sql), actor.shopId, data.batchId);
        if (!status.done && status.phase !== "missing" && status.phase !== "undone" && status.phase !== "discarded") {
          await enqueueWorkbookCommit(process.env, {
            batchId: data.batchId,
            shopId: actor.shopId,
            userId: actor.userId,
            role: actor.role,
            isOwner: actor.isOwner,
            grantId: data.grantId ?? "",
          }).catch(friendly);
        }
        return status;
      }
    }
    return inShopTransaction(async (q) => {
      const { value, proof } = await commitMajorStep(
        q,
        context.userId,
        "workbook.import",
        data.grantId ?? "",
        process.env,
        String(data.batchId),
        () => commitEstimating(q, async (fn) => fn(q), actor, data.batchId, estimatingSecret()),
      );
      return { ...value, proof };
    }).catch(friendly);
  });

export const undoEstimatingImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { undoEstimating } = await import("./estimating-workbook-run.ts");
    return inShopTransaction(async (q) => {
      const { value, proof } = await commitMajorStep(
        q,
        context.userId,
        "estimating.undo",
        data.grantId ?? "",
        process.env,
        String(data.batchId),
        () => undoEstimating(q, chunkTx, actor, data.batchId),
      );
      return { ...value, proof };
    }).catch(friendly);
  });

export const retireStaleEstimatingLists = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { retireStaleEstimatingLists: retire } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    return retire(qOf(sql), chunkTx, actor, data.batchId).catch(friendly);
  });

export const removeEstimatingHistory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id, grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { removeEstimatingHistory: remove } = await import("./estimating-workbook-run.ts");
    return inShopTransaction(async (q) => {
      const { proof } = await commitMajorStep(
        q,
        context.userId,
        "workbook.history",
        data.grantId ?? "",
        process.env,
        String(data.batchId),
        () => remove(q, async (fn) => fn(q), actor, data.batchId),
      );
      return { ok: true as const, proof };
    }).catch(friendly);
  });

export const clearEstimatingHistory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { clearEstimatingHistory: clear } = await import("./estimating-workbook-run.ts");
    return inShopTransaction(async (q) => {
      const { value, proof } = await commitMajorStep(
        q,
        context.userId,
        "workbook.history",
        data.grantId ?? "",
        process.env,
        "history",
        () => clear(q, async (fn) => fn(q), actor),
      );
      return { ...value, proof };
    }).catch(friendly);
  });

export const discardEstimatingImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: Id }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId).catch(friendly);
    const { discardEstimating } = await import("./estimating-workbook-run.ts");
    const sql = await getSql();
    await discardEstimating(qOf(sql), actor, data.batchId).catch(friendly);
    return { ok: true };
  });
