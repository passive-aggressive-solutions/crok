import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireCleanUpload } from "@/lib/file-scan";
import { jobEditMiddleware, jobViewMiddleware } from "@/lib/job-scope";
import { getSql } from "@/lib/db";
import { loadJobForUser } from "@/lib/jobs";
import { assertProposalEditable } from "@/lib/accepted-estimate-lock";
import { stripWrappingQuotes } from "@/lib/imported-quotes";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { noteChange } from "@/lib/changelog";
import {
  NOTE_IMAGE_ESTIMATE_MAX,
  NOTE_IMAGE_ONE_OFF_MAX,
  cleanNoteImageCaption,
  cleanNoteImageName,
  cleanNoteImageTags,
  noteImageCountOk,
  noteImageMatches,
  noteImageUrl,
  validateNoteImageUpload,
  type NoteImageSize,
} from "@/lib/note-image-core";
import { prepareNoteImage } from "@/lib/note-image-process";
import {
  addNoteAttachment,
  applyMoveLineNote,
  countEstimateImages,
  countOneOffImages,
  deleteShopImage,
  insertShopImage,
  listNoteAttachments,
  listShopImages,
  removeNoteAttachment,
  shopImageBytes,
  shopImageFor,
  updateShopImageMeta,
  type NoteQuery,
} from "@/lib/note-images-db";
import { NOTE_LIBRARY_ADMIN_ONLY, canManageNoteLibrary, imageIdsInText } from "@/lib/proposal-notes-core";

function sqlQuery(): NoteQuery {
  return {
    query: async <T>(text: string, params?: unknown[]) => {
      const sql = await getSql();
      return sql.query<T>(text, params);
    },
  };
}

async function actorShop(actorUserId: string) {
  const { shopAccessFor, shopIdFor } = await import("@/lib/access");
  const [me, shopId] = await Promise.all([shopAccessFor(actorUserId), shopIdFor(actorUserId)]);
  return { me, shopId };
}

function sizeOf(value: string | undefined): NoteImageSize {
  if (value === "small" || value === "full" || value === "medium") return value;
  return "medium";
}

export const listNoteLibrary = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ q: z.string().max(80).optional() }).parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const { me, shopId } = await actorShop(context.actorUserId);
    const images = (await listShopImages(sqlQuery(), shopId, true)).filter((image) =>
      noteImageMatches(image, data.q ?? ""),
    );
    return {
      canManage: canManageNoteLibrary(me),
      images: images.map((image) => ({
        ...image,
        src: noteImageUrl(image.id, "full"),
        thumb: noteImageUrl(image.id, "thumb"),
      })),
    };
  });

export const uploadNoteImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => {
    if (typeof FormData !== "undefined" && input instanceof FormData) {
      const file = input.get("file");
      if (!(file instanceof Blob)) throw new Error("Select an image");
      const text = (key: string) => {
        const value = input.get(key);
        return typeof value === "string" ? value : "";
      };
      return {
        file,
        ref: text("ref"),
        name: text("name"),
        tags: text("tags"),
        defaultSize: text("defaultSize"),
        defaultCaption: text("defaultCaption"),
        saveToLibrary: text("saveToLibrary") === "1" || text("saveToLibrary") === "true",
      };
    }
    throw new Error("Select an image");
  })
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const { me, shopId } = await actorShop(context.actorUserId);
    if (!shopId.trim()) throw new Error("That image needs a shop.");
    if (data.saveToLibrary && !canManageNoteLibrary(me)) throw new Error(NOTE_LIBRARY_ADMIN_ONLY);
    const job = await loadJobForUser(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const buf = Buffer.from(await data.file.arrayBuffer());
    const type = validateNoteImageUpload(buf);
    await requireCleanUpload(buf);
    const q = sqlQuery();
    if (!data.saveToLibrary) {
      const oneOff = await countOneOffImages(q, shopId);
      if (!noteImageCountOk(oneOff, NOTE_IMAGE_ONE_OFF_MAX)) {
        throw new Error(`Save up to ${NOTE_IMAGE_ONE_OFF_MAX} images that are not in the library.`);
      }
      const count = await countEstimateImages(q, shopId, job.id);
      if (!noteImageCountOk(count, NOTE_IMAGE_ESTIMATE_MAX)) {
        throw new Error(`An estimate holds up to ${NOTE_IMAGE_ESTIMATE_MAX} images.`);
      }
    }
    const prepared = await prepareNoteImage(buf, type);
    const given = "name" in data.file ? String(data.file.name) : "";
    const id = await insertShopImage(q, {
      shopId,
      name: cleanNoteImageName(data.name || given),
      tags: cleanNoteImageTags(data.tags),
      defaultSize: sizeOf(data.defaultSize),
      defaultCaption: cleanNoteImageCaption(data.defaultCaption),
      contentType: prepared.contentType,
      byteSize: prepared.bytes.length,
      width: prepared.width,
      height: prepared.height,
      data: prepared.bytes,
      thumb: prepared.thumb,
      thumbType: prepared.thumbType,
      inLibrary: data.saveToLibrary,
      createdBy: context.actorUserId,
    });
    await noteChange(context.actorUserId, "estimate", `{who} added an image on estimate ${job.number}.`);
    return {
      id,
      name: cleanNoteImageName(data.name || given),
      src: noteImageUrl(id, "full"),
      thumb: noteImageUrl(id, "thumb"),
      width: prepared.width,
      height: prepared.height,
      defaultSize: sizeOf(data.defaultSize),
      defaultCaption: cleanNoteImageCaption(data.defaultCaption),
      inLibrary: data.saveToLibrary,
    };
  });

export const removeNoteLibraryImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { me, shopId } = await actorShop(context.actorUserId);
    if (!canManageNoteLibrary(me)) throw new Error(NOTE_LIBRARY_ADMIN_ONLY);
    await deleteShopImage(sqlQuery(), shopId, data.id);
    await noteChange(context.actorUserId, "estimate", `{who} removed a library image.`);
    return { ok: true };
  });

export const saveNoteLibraryImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      id: z.number().int().positive(),
      name: z.string().max(80),
      tags: z.string().max(120),
      defaultSize: z.enum(["small", "medium", "full"]),
      defaultCaption: z.string().max(200),
      inLibrary: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { me, shopId } = await actorShop(context.actorUserId);
    if (!canManageNoteLibrary(me)) throw new Error(NOTE_LIBRARY_ADMIN_ONLY);
    await updateShopImageMeta(sqlQuery(), shopId, data.id, {
      name: cleanNoteImageName(data.name),
      tags: cleanNoteImageTags(data.tags),
      defaultSize: data.defaultSize,
      defaultCaption: cleanNoteImageCaption(data.defaultCaption),
      inLibrary: data.inLibrary,
    });
    return { ok: true };
  });

export const attachNoteImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      sectionId: z.number().int().positive(),
      imageId: z.number().int().positive(),
      caption: z.string().max(200).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    if (!(job.sections ?? []).some((section) => section.id === data.sectionId)) throw new Error("Section not found");
    const { shopId } = await actorShop(context.actorUserId);
    const image = await shopImageFor(sqlQuery(), shopId, data.imageId);
    if (!image) throw new Error("That image is not in this shop.");
    const id = await addNoteAttachment(sqlQuery(), {
      shopId,
      projectId: job.id,
      sectionId: data.sectionId,
      imageId: data.imageId,
      caption: cleanNoteImageCaption(data.caption || image.defaultCaption),
    });
    return { id };
  });

export const detachNoteImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const { shopId } = await actorShop(context.actorUserId);
    await removeNoteAttachment(sqlQuery(), shopId, job.id, data.id);
    return { ok: true };
  });

export const saveLineNotes = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      id: z.number().int().positive(),
      notes: z.string().max(8000),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const line = job.items.find((item) => item.id === data.id);
    if (!line) throw new Error("Line not found");
    if (line.purchased) throw new Error("That line is purchased and stays as it is.");
    const notes = stripWrappingQuotes(data.notes);
    const sql = await getSql();
    await sql.query(
      `update line_items set line_notes = $4
        where id = $1 and project_id = $2 and user_id = $3 and purchased = false`,
      [data.id, job.id, context.userId, notes],
    );
    return loadJobForUser(context.userId, job.number);
  });

export const moveLineNoteToSection = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      sectionId: z.number().int().positive(),
      lineId: z.number().int().positive(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const section = (job.sections ?? []).find((row) => row.id === data.sectionId);
    if (!section) throw new Error("Section not found");
    if (section.locked) throw new Error("That section is locked.");
    const line = job.items.find((item) => item.id === data.lineId);
    if (!line || line.estimateSectionId !== data.sectionId) throw new Error("That line is not in this section.");
    const previous = {
      sectionNotes: section.description ?? "",
      proposalNotes: section.proposalNotes === true,
      lineNotes: line.notes ?? "",
      lineDescription: line.description,
    };
    await applyMoveLineNote(sqlQuery(), {
      userId: context.userId,
      projectId: job.id,
      sectionId: data.sectionId,
      lineId: data.lineId,
    });
    await noteChange(context.actorUserId, "estimate", `{who} moved a line note on estimate ${job.number}.`);
    return { job: await loadJobForUser(context.userId, job.number), undo: { ...previous, sectionId: data.sectionId, lineId: data.lineId } };
  });

export const undoMoveLineNote = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      sectionId: z.number().int().positive(),
      lineId: z.number().int().positive(),
      sectionNotes: z.string().max(4000),
      proposalNotes: z.boolean(),
      lineNotes: z.string().max(8000),
      lineDescription: z.string().max(8000),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    assertProposalEditable(job.status, job.bidState);
    const section = (job.sections ?? []).find((row) => row.id === data.sectionId);
    if (!section || section.locked) throw new Error("That section is locked.");
    const sql = await getSql();
    await sql.query(
      `update estimate_sections set description = $4, proposal_notes = $5
        where id = $1 and project_id = $2 and user_id = $3`,
      [data.sectionId, job.id, context.userId, data.sectionNotes, data.proposalNotes],
    );
    await sql.query(
      `update line_items set line_notes = $4, description = $5
        where id = $1 and project_id = $2 and user_id = $3 and purchased = false`,
      [data.lineId, job.id, context.userId, data.lineNotes, data.lineDescription],
    );
    return loadJobForUser(context.userId, job.number);
  });

export type ProposalNoteMedia = {
  images: { id: number; name: string; src: string; width: number; height: number }[];
  attachments: { id: number; sectionId: number; imageId: number; caption: string; name: string }[];
};

export const getProposalNoteMedia = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }): Promise<ProposalNoteMedia> => {
    const job = await loadJobForUser(context.userId, data.ref);
    const { shopId } = await actorShop(context.actorUserId);
    const q = sqlQuery();
    const attachments = await listNoteAttachments(q, shopId, job.id);
    const texts = [
      ...(job.sections ?? []).map((section) => section.description || ""),
      ...job.items.map((item) => `${item.description}\n${item.notes || ""}`),
    ];
    const ids = new Set<number>([...imageIdsInText(texts.join("\n")), ...attachments.map((row) => row.imageId)]);
    const images = [];
    for (const id of ids) {
      const image = await shopImageFor(q, shopId, id);
      if (!image) continue;
      images.push({
        id: image.id,
        name: image.name,
        src: noteImageUrl(image.id, "full"),
        width: image.width,
        height: image.height,
      });
    }
    return {
      images,
      attachments: attachments.map((row) => ({
        id: row.id,
        sectionId: row.sectionId,
        imageId: row.imageId,
        caption: row.caption,
        name: row.name,
      })),
    };
  });

export async function loadNoteImageBytes(
  userId: string,
  id: number,
  kind: "full" | "thumb",
): Promise<{ contentType: string; buf: Buffer } | null> {
  const { shopIdFor } = await import("@/lib/access");
  const shopId = await shopIdFor(userId);
  const file = await shopImageBytes(sqlQuery(), shopId, id, kind);
  if (!file) return null;
  return { contentType: file.contentType, buf: file.bytes };
}

/** Ids named in note text. Kept next to the media loader so a missed import fails typecheck. */
export function imageIdsInUsedNotes(texts: readonly string[]): number[] {
  return imageIdsInText(texts.join("\n"));
}
