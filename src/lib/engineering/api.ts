/**
 * Signed-in drawing vault API. The module gate runs before any file or lock work.
 * A closed module returns the unknown-path 404.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import type { Sql } from "@/lib/db";
import { withShopScope } from "@/lib/shop-scope";
import { dbSource } from "@/lib/db";
import { withDenialAudit } from "./denial-audit.ts";
import { canEditVaultSettings, engineeringLevel } from "./roles.ts";
import { browseDrawings } from "./browse.ts";
import { cleanupLoadtestDrawings } from "./load-cleanup.ts";
import { compareDrawings, previewDrawing } from "./preview.ts";
import { addMark, markupStatus, openMarkupDraft, removeMark, submitMarkupRequest, updateMark } from "./markup.ts";
import { DrawingForbidden, ENGINEERING_NOT_FOUND } from "./gate.ts";
import { deleteModuleFile } from "../module-volume.ts";
import { openDrawingAdd, putDrawingAddChunk } from "./add-batch.ts";
import { ADD_BATCH_FILE_CAP } from "./add-batch-core.ts";
import {
  beginDrawingUpload,
  cancelCheckout,
  checkInDrawing,
  checkoutDrawing,
  downloadDrawing,
  drawingHistory,
  listDrawings,
  receiveDrawingChunk,
  saveDrawingFields,
  searchHoldTargets,
  storeDrawing,
  type VaultActor,
} from "./store.ts";
import {
  advanceDrawingImport,
  beginDrawingImport,
  cancelDrawingImport,
  drawingImportLog,
  ImportBatchFailed,
  markImportFailed,
  openDrawingImport,
  pauseDrawingImport,
  previewDrawingImport,
  putDrawingImportChunk,
  readDrawingImport,
  saveDrawingImportSheet,
  suggestSheet,
  undoDrawingImport,
} from "./import-run.ts";
import {
  addFolder,
  addProperty,
  addState,
  addTemplate,
  allocateDrawingNumber,
  applyTemplate,
  moveDrawingState,
  moveFolder,
  readVaultStructure,
  removeFolder,
  removeProperty,
  removeState,
  removeTemplate,
  renameFolder,
  restoreFolder,
  saveNumberScheme,
  saveStateMoves,
  stampNewDrawing,
  trashFolder,
  trashVaultSelection,
} from "./structure.ts";
import { TITLE_FIELDS } from "./title-block-core.ts";
import { readTitleMap, saveTitleMap } from "./title-block.ts";
import {
  approveDrawing,
  commitVaultPurge,
  emptyVaultTrash,
  forceUnlockDrawing,
  importDrawingsStub,
  issueDrawing,
  previewVaultPurge,
  readVaultSettings,
  restoreDrawing,
  saveVaultSettings,
  setVaultHold,
  softDeleteDrawing,
  submitDrawingReview,
} from "./workflow.ts";

async function actorFor(userId: string): Promise<VaultActor> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const rows = await withShopScope(shopId, userId, (tx) =>
    tx.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, me.role],
    ),
  );
  const fromRole = engineeringLevel(rows[0]?.defaults);
  return {
    userId,
    shopId,
    role: me.role,
    isOwner: me.isOwner,
    access: { ...me.access, engineering: me.access.engineering ?? fromRole ?? "none" },
  };
}

/**
 * One shop transaction for this request.
 * set_config is local to the transaction, so the next import slice sets the shop again
 * on whichever pooled connection it is given.
 * A failed import slice rolls back with the transaction. The failed status is written after that.
 */
async function inShop<T>(actor: VaultActor, fn: (tx: Sql) => Promise<T>): Promise<T> {
  try {
    return await withDenialAudit(<R,>(run: (tx: Sql) => Promise<R>) => withShopScope(actor.shopId, actor.userId, run), fn, {
      rollsBack: dbSource === "postgres",
      fallback: (err) =>
        err instanceof DrawingForbidden
          ? { shopId: actor.shopId, drawingId: null, revisionId: null, action: "denied", actor: actor.userId, detail: err.message }
          : null,
      onAuditError: () => {
        /* The request error still reaches the caller. */
      },
    });
  } catch (err) {
    if (err instanceof ImportBatchFailed) {
      try {
        await withShopScope(actor.shopId, actor.userId, (tx) => markImportFailed(tx, actor, err.batchId, err.detail));
      } catch {
        /* The batch stays as the last committed slice left it. The desk still sees the import error. */
      }
    }
    throw err;
  }
}

const fileInput = z.object({
  filename: z.string().min(1).max(180),
  base64: z.string().min(1),
});

export const storeDrawingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        fieldJobId: z.number().int().positive().nullable().optional(),
        assignNumber: z.boolean().optional(),
        file: fileInput,
        plot: fileInput.optional(),
        title: z.string().max(200).optional(),
        drawingNumber: z.string().max(80).optional(),
        discipline: z.string().max(80).optional(),
        revisionLabel: z.string().max(40).optional(),
        comment: z.string().max(2000).optional(),
        folderId: z.string().max(40).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, async (tx) => {
      let drawingNumber = data.drawingNumber;
      if ((!drawingNumber || !drawingNumber.trim()) && data.assignNumber) {
        drawingNumber = await allocateDrawingNumber(tx, actor.shopId, actor.userId);
      }
      const stored = await storeDrawing(tx, actor, {
        fieldJobId: data.fieldJobId,
        folderId: data.folderId,
        file: { filename: data.file.filename, bytes: Buffer.from(data.file.base64, "base64") },
        plot: data.plot ? { filename: data.plot.filename, bytes: Buffer.from(data.plot.base64, "base64") } : null,
        title: data.title,
        drawingNumber,
        discipline: data.discipline,
        revisionLabel: data.revisionLabel,
        comment: data.comment,
      });
      if (stored && "drawingId" in stored) await stampNewDrawing(tx, actor, stored.drawingId);
      return stored;
    });
  });

const addIncoming = z.object({
  key: z.string().min(1).max(420),
  filename: z.string().min(1).max(180),
  relativePath: z.string().min(1).max(400),
  size: z.number().int().nonnegative(),
});

export const openDrawingAddFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        folderId: z.string().max(40).nullable().optional(),
        folderPick: z.boolean(),
        preserveFolders: z.boolean(),
        conflict: z.enum(["skip", "revision"]),
        comment: z.string().max(2000).optional(),
        files: z.array(addIncoming).min(1).max(ADD_BATCH_FILE_CAP),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => openDrawingAdd(tx, actor, data));
  });

export const putDrawingAddChunkFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        batchId: z.string().min(1).max(40),
        key: z.string().min(1).max(420),
        grantId: z.string().max(80),
        part: z.enum(["file", "plot"]),
        offset: z.number().int().nonnegative(),
        base64: z.string().min(1).max(2_000_000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) =>
      putDrawingAddChunk(tx, actor, {
        batchId: data.batchId,
        key: data.key,
        grantId: data.grantId,
        part: data.part,
        offset: data.offset,
        bytes: Buffer.from(data.base64, "base64"),
      }, process.env),
    );
  });

export const checkoutDrawingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ drawingId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => checkoutDrawing(tx, actor, data.drawingId));
  });

export const checkInDrawingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        drawingId: z.string().min(1).max(40),
        file: fileInput,
        comment: z.string().max(2000),
        plot: fileInput.optional(),
        revisionLabel: z.string().max(40).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => checkInDrawing(tx, actor, {
      drawingId: data.drawingId,
      file: { filename: data.file.filename, bytes: Buffer.from(data.file.base64, "base64") },
      comment: data.comment,
      plot: data.plot ? { filename: data.plot.filename, bytes: Buffer.from(data.plot.base64, "base64") } : null,
      revisionLabel: data.revisionLabel,
    }));
  });

export const cancelDrawingCheckout = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ drawingId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => cancelCheckout(tx, actor, data.drawingId));
  });

export const listDrawingRegister = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        fieldJobId: z.number().int().positive().nullable().optional(),
        status: z.enum(["", "draft", "review", "approved", "issued", "superseded"]).optional(),
        mine: z.boolean().optional(),
        checkout: z.enum(["any", "out", "mine"]).optional(),
        q: z.string().max(80).optional(),
        trash: z.boolean().optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => listDrawings(tx, actor, data));
  });

export const searchVaultHoldTargets = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ q: z.string().max(80).optional() }).parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => searchHoldTargets(tx, actor, data.q ?? ""));
  });

export const saveDrawingFieldsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        drawingId: z.string().min(1).max(40),
        title: z.string().max(200).optional(),
        drawingNumber: z.string().max(80).optional(),
        discipline: z.string().max(80).optional(),
        folderId: z.string().max(40).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => saveDrawingFields(tx, actor, data));
  });

export const getDrawingHistory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ drawingId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => drawingHistory(tx, actor, data.drawingId));
  });

export const downloadDrawingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        drawingId: z.string().min(1).max(40),
        revisionId: z.string().min(1).max(40).optional(),
        plot: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const file = await inShop(actor, (tx) => downloadDrawing(tx, actor, data));
    if (!("bytes" in file)) return file;
    return {
      filename: file.filename,
      originalFilename: file.originalFilename,
      contentDisposition: file.contentDisposition,
      contentType: file.contentType,
      sha256: file.sha256,
      revisionId: file.revisionId,
      byteLength: file.bytes.length,
      base64: file.bytes.toString("base64"),
    };
  });

/** Bytes for the signed-in download route. The attachment name is the vault number and revision. */
export async function openDrawingDownload(
  userId: string,
  input: { drawingId: string; revisionId?: string | null; plot?: boolean },
) {
  const actor = await actorFor(userId);
  return withShopScope(actor.shopId, actor.userId, (tx) => downloadDrawing(tx, actor, input));
}

export const beginDrawingFileUpload = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["dwg", "plot"]),
        filename: z.string().min(1).max(180),
        totalBytes: z.number().int().positive(),
        intent: z.enum(["store", "checkin"]).optional(),
        drawingId: z.number().int().positive().optional(),
        fieldJobId: z.number().int().positive().optional(),
        comment: z.string().max(2000).optional(),
        title: z.string().max(200).optional(),
        drawingNumber: z.string().max(80).optional(),
        discipline: z.string().max(80).optional(),
        revisionLabel: z.string().max(40).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => beginDrawingUpload(tx, actor, data));
  });

export const submitDrawingForReview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ revisionId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => submitDrawingReview(tx, actor, data.revisionId));
  });

export const approveDrawingRevision = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ revisionId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => approveDrawing(tx, actor, data.revisionId));
  });

export const issueDrawingRevision = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ revisionId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => issueDrawing(tx, actor, data.revisionId));
  });

export const forceUnlockDrawingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ drawingId: z.string().min(1).max(40), grantId: z.string().max(80) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => forceUnlockDrawing(tx, actor, data.drawingId, data.grantId, process.env));
  });

export const deleteDrawingRecord = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        drawingId: z.string().min(1).max(40).optional(),
        revisionId: z.string().min(1).max(40).optional(),
        grantId: z.string().max(80),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => softDeleteDrawing(tx, actor, data, data.grantId, process.env));
  });

export const restoreDrawingRecord = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        drawingId: z.string().min(1).max(40).optional(),
        revisionId: z.string().min(1).max(40).optional(),
        grantId: z.string().max(80),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => restoreDrawing(tx, actor, data, data.grantId, process.env));
  });

export const importDrawings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => importDrawingsStub(tx, actor, data.grantId, process.env));
  });

export const getVaultSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => readVaultSettings(tx, actor));
  });

export const saveVaultSettingsFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        grantId: z.string().max(80),
        checkoutExpirySeconds: z.number().int().nullable(),
        maxBytes: z.number().int().positive(),
        retentionMode: z.enum(["keep_all", "draft_prune", "keep_last_n", "years_after_close"]),
        draftPruneDays: z.number().int().min(1).max(3650),
        keepLastN: z.number().int().min(1).max(500),
        yearsAfterClose: z.number().int().min(1).max(100),
        blockedExtensions: z.array(z.string().max(20)).max(60),
        markupEnabled: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const { grantId, ...settings } = data;
    return inShop(actor, (tx) => saveVaultSettings(tx, actor, settings, grantId, process.env));
  });

export const setVaultHoldFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        grantId: z.string().max(80),
        drawingId: z.number().int().positive().nullable().optional(),
        fieldJobId: z.number().int().positive().nullable().optional(),
        on: z.boolean(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => setVaultHold(tx, actor, data, data.grantId, process.env));
  });

export const previewDrawingPurge = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => previewVaultPurge(tx, actor));
  });

export const commitDrawingPurge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => commitVaultPurge(tx, actor, data.grantId, process.env));
  });

/**
 * Library Empty trash. Spends drawing.purge for this shop, removes only what is in Trash,
 * and returns the real counts. Volume objects are removed after the delete has committed.
 */
export const emptyDrawingTrash = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const result = await inShop(actor, (tx) => emptyVaultTrash(tx, actor, data.grantId, process.env));
    if (!("removed" in result)) return result;
    let files = 0;
    for (const item of result.objects) {
      try {
        await withShopScope(actor.shopId, actor.userId, (tx) =>
          deleteModuleFile(tx, {
            moduleId: "engineering",
            volumeId: item.volumeId,
            shopId: actor.shopId,
            callerShopId: actor.shopId,
            id: item.key,
          }),
        );
        files += 1;
      } catch {
        /* The rows are gone. A left-over object is reported by the volume check. */
      }
    }
    return { removed: result.removed, folders: result.folders, held: result.held, files };
  });

const conflict = z.enum(["skip", "revision", "rename"]);

export const readTitleMapFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => readTitleMap(tx, actor));
  });

export const saveTitleMapFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        grantId: z.string().max(80),
        enabled: z.boolean(),
        tags: z.array(z.object({ tag: z.string().max(64), field: z.enum(TITLE_FIELDS) })).max(40),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => saveTitleMap(tx, actor, data, data.grantId, process.env));
  });

export const readVaultStructureFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => readVaultStructure(tx, actor));
  });

export const changeVaultStructure = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .discriminatedUnion("op", [
        z.object({
          op: z.literal("scheme"),
          prefix: z.string().max(20),
          separator: z.string().max(3),
          width: z.number().int(),
          nextSeq: z.number().int(),
        }),
        z.object({ op: z.literal("addFolder"), parentId: z.string().max(40).nullable(), name: z.string().max(80) }),
        z.object({ op: z.literal("renameFolder"), folderId: z.string().max(40), name: z.string().max(80), grantId: z.string().max(80) }),
        z.object({
          op: z.literal("moveFolder"),
          folderId: z.string().max(40),
          parentId: z.string().max(40).nullable(),
          grantId: z.string().max(80),
        }),
        z.object({ op: z.literal("removeFolder"), folderId: z.string().max(40), grantId: z.string().max(80) }),
        z.object({ op: z.literal("trashFolder"), folderId: z.string().max(40) }),
        z.object({
          op: z.literal("trashSelection"),
          folderIds: z.array(z.string().max(40)).max(80),
          fileIds: z.array(z.string().max(40)).max(200),
          grantId: z.string().max(80),
        }),
        z.object({ op: z.literal("restoreFolder"), folderId: z.string().max(40), grantId: z.string().max(80) }),
        z.object({ op: z.literal("addTemplate"), name: z.string().max(80), tree: z.string().max(8000) }),
        z.object({ op: z.literal("removeTemplate"), templateId: z.string().max(40), grantId: z.string().max(80) }),
        z.object({
          op: z.literal("applyTemplate"),
          templateId: z.string().max(40),
          parentId: z.string().max(40).nullable(),
        }),
        z.object({
          op: z.literal("addProperty"),
          name: z.string().max(60),
          valueType: z.enum(["text", "number", "date", "pick"]),
          required: z.boolean(),
          pickList: z.string().max(1000),
        }),
        z.object({ op: z.literal("removeProperty"), propertyId: z.string().max(40), grantId: z.string().max(80) }),
        z.object({ op: z.literal("addState"), name: z.string().max(40) }),
        z.object({ op: z.literal("removeState"), stateId: z.string().max(40), grantId: z.string().max(80) }),
        z.object({
          op: z.literal("moves"),
          moves: z.array(z.object({ fromId: z.string().max(40), toId: z.string().max(40), role: z.enum(["edit", "admin"]) })).max(200),
        }),
        z.object({
          op: z.literal("moveDrawing"),
          drawingId: z.string().max(40),
          stateId: z.string().max(40),
          grantId: z.string().max(80),
        }),
      ])
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    const env = process.env;
    return inShop(actor, async (tx) => {
      if (data.op === "scheme") return saveNumberScheme(tx, actor, data);
      if (data.op === "addFolder") return addFolder(tx, actor, data);
      if (data.op === "renameFolder") return renameFolder(tx, actor, data, data.grantId, env);
      if (data.op === "moveFolder") return moveFolder(tx, actor, data, data.grantId, env);
      if (data.op === "removeFolder") return removeFolder(tx, actor, data.folderId, data.grantId, env);
      if (data.op === "trashFolder") return trashFolder(tx, actor, data.folderId, "", env);
      if (data.op === "trashSelection") return trashVaultSelection(tx, actor, data, data.grantId, env);
      if (data.op === "restoreFolder") return restoreFolder(tx, actor, data.folderId, data.grantId, env);
      if (data.op === "addTemplate") return addTemplate(tx, actor, data);
      if (data.op === "removeTemplate") return removeTemplate(tx, actor, data.templateId, data.grantId, env);
      if (data.op === "applyTemplate") return applyTemplate(tx, actor, data);
      if (data.op === "addProperty") return addProperty(tx, actor, data);
      if (data.op === "removeProperty") return removeProperty(tx, actor, data.propertyId, data.grantId, env);
      if (data.op === "addState") return addState(tx, actor, data.name);
      if (data.op === "removeState") return removeState(tx, actor, data.stateId, data.grantId, env);
      if (data.op === "moves") return saveStateMoves(tx, actor, data.moves);
      return moveDrawingState(tx, actor, data, data.grantId, env);
    });
  });

export const openDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        source: z.enum(["vault", "pdm", "folder", "zip"]),
        conflict,
        targetFolderId: z.string().max(40).nullable(),
        path: z.string().max(400).optional(),
        filename: z.string().max(180).optional(),
        totalBytes: z.number().int().nonnegative().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => openDrawingImport(tx, actor, data, process.env));
  });

export const putDrawingImportChunkFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ batchId: z.string().min(1).max(40), offset: z.number().int().nonnegative(), base64: z.string().min(1) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => putDrawingImportChunk(tx, actor, {
      batchId: data.batchId,
      offset: data.offset,
      bytes: Buffer.from(data.base64, "base64"),
    }));
  });

export const saveDrawingImportSheetFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        batchId: z.string().min(1).max(40),
        csvText: z.string().max(2_000_000),
        mapping: z.record(z.string().max(80), z.string().max(80)),
        conflict,
        targetFolderId: z.string().max(40).nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => saveDrawingImportSheet(tx, actor, data));
  });

export const suggestDrawingImportSheet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ source: z.enum(["vault", "pdm", "folder", "zip"]), csvText: z.string().max(2_000_000) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => suggestSheet(tx, actor, data.source, data.csvText));
  });

export const previewDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => previewDrawingImport(tx, actor, data.batchId, { env: process.env }));
  });

export const beginDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40), grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => beginDrawingImport(tx, actor, data.batchId, data.grantId, process.env));
  });

export const advanceDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => advanceDrawingImport(tx, actor, data.batchId));
  });

export const pauseDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => pauseDrawingImport(tx, actor, data.batchId));
  });

export const cancelDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => cancelDrawingImport(tx, actor, data.batchId));
  });

export const readDrawingImportFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => readDrawingImport(tx, actor, data.batchId));
  });

export const drawingImportLogFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => drawingImportLog(tx, actor, data.batchId));
  });

export const dropDrawingImportFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batchId: z.string().min(1).max(40), grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => undoDrawingImport(tx, actor, data.batchId, data.grantId, process.env));
  });

export const putDrawingChunk = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        uploadId: z.string().min(8).max(40),
        offset: z.number().int().nonnegative(),
        base64: z.string().min(1),
        plotUploadId: z.string().min(8).max(40).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => receiveDrawingChunk(tx, actor, {
      uploadId: data.uploadId,
      offset: data.offset,
      bytes: Buffer.from(data.base64, "base64"),
      plotUploadId: data.plotUploadId,
    }));
  });

const browseInput = z.object({
  fieldJobId: z.number().int().positive().nullable().optional(),
  q: z.string().max(80).optional(),
  type: z.string().max(16).optional(),
  sizeMin: z.number().int().nonnegative().nullable().optional(),
  sizeMax: z.number().int().nonnegative().nullable().optional(),
  checkout: z.enum(["any", "out", "free"]).optional(),
  who: z.string().max(80).optional(),
  sort: z.enum(["name", "size", "status", "job", "checkout"]).optional(),
  loadtest: z.enum(["all", "hide", "only"]).optional(),
  page: z.number().int().positive().optional(),
  pageSize: z.number().int().positive().max(40).optional(),
});

export const browseDrawingVault = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => browseInput.parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => browseDrawings(tx, actor, data));
  });

export const previewDrawingFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ drawingId: z.string().min(1).max(40), revisionId: z.string().min(1).max(40).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => previewDrawing(tx, actor, data));
  });

export const compareDrawingFiles = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        leftDrawingId: z.string().min(1).max(40),
        leftRevisionId: z.string().min(1).max(40).optional(),
        rightDrawingId: z.string().min(1).max(40).optional(),
        rightRevisionId: z.string().min(1).max(40).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => compareDrawings(tx, actor, data));
  });

export const clearLoadtestDrawings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    if (!canEditVaultSettings(actor)) return ENGINEERING_NOT_FOUND;
    return inShop(actor, (tx) =>
      cleanupLoadtestDrawings(tx, {
        shopId: actor.shopId,
        userId: actor.userId,
        via: "app",
        grantId: data.grantId,
        env: process.env,
        removeVolume: (volumeId, key) =>
          deleteModuleFile(tx, {
            moduleId: "engineering",
            volumeId,
            shopId: actor.shopId,
            callerShopId: actor.shopId,
            id: key,
          }),
      }),
    );
  });

// ---- drawing markup. Off until the company turns it on. A refusal comes back as a value so its audit row is kept. ----

const idText = z.string().min(1).max(40).regex(/^\d+$/);
const markBody = z
  .record(z.string(), z.unknown())
  .refine((value) => JSON.stringify(value).length <= 24000, "That mark is too large.");

export const getMarkupStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => markupStatus(tx, actor));
  });

export const openMarkupDraftFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ drawingId: idText, revisionId: idText }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => openMarkupDraft(tx, actor, data));
  });

export const saveMarkupMarkFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ requestId: idText, markId: idText.optional(), mark: markBody }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) =>
      data.markId ? updateMark(tx, actor, data.requestId, data.markId, data.mark) : addMark(tx, actor, data.requestId, data.mark),
    );
  });

export const removeMarkupMarkFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ requestId: idText, markId: idText }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => removeMark(tx, actor, data.requestId, data.markId));
  });

export const submitMarkupRequestFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ requestId: idText, title: z.string().max(200) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return inShop(actor, (tx) => submitMarkupRequest(tx, actor, data.requestId, data.title));
  });
