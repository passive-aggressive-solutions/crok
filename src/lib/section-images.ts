import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireCleanUpload } from "@/lib/file-scan";
import { jobEditMiddleware, jobViewMiddleware } from "@/lib/job-scope";
import { getSql } from "@/lib/db";
import { loadJobForUser } from "@/lib/jobs";
import { proposalIsEditable, proposalLockedError } from "@/lib/accepted-estimate-lock";
import { ESTIMATE_READ_ONLY_MESSAGE } from "@/lib/estimate-scope-core";
import { noteChange } from "@/lib/changelog";
import {
  NOTE_IMAGE_ESTIMATE_MAX,
  NOTE_IMAGE_ONE_OFF_MAX,
  cleanNoteImageName,
  noteImageCountOk,
  noteImageUrl,
} from "@/lib/note-image-core";
import { prepareSectionImage } from "@/lib/section-image-format";
import {
  countEstimateImages,
  countOneOffImages,
  deleteShopImage,
  insertShopImage,
  shopImageFor,
  type NoteQuery,
} from "@/lib/note-images-db";
import { sameImageIdSet } from "@/lib/section-images-core";
import {
  countSectionImages,
  insertSectionImage,
  listSectionImageRows,
  orderSectionImages,
  removeSectionImageRow,
} from "@/lib/section-images-db";

function sqlQuery(): NoteQuery {
  return {
    query: async <T>(text: string, params?: unknown[]) => {
      const sql = await getSql();
      return sql.query<T>(text, params);
    },
  };
}

async function shopIdForActor(actorUserId: string): Promise<string> {
  const { shopIdFor } = await import("@/lib/access");
  return shopIdFor(actorUserId);
}

export type SectionImageView = {
  id: number;
  sectionId: number;
  imageId: number;
  name: string;
  sortOrder: number;
  width: number;
  height: number;
  src: string;
  thumb: string;
};

function toView(row: {
  id: number;
  sectionId: number;
  imageId: number;
  name: string;
  sortOrder: number;
  width: number;
  height: number;
}): SectionImageView {
  return {
    ...row,
    src: noteImageUrl(row.imageId, "full"),
    thumb: noteImageUrl(row.imageId, "thumb"),
  };
}

async function openSection(userId: string, ref: string, sectionId: number) {
  const job = await loadJobForUser(userId, ref);
  if (!proposalIsEditable(job.status, job.bidState)) throw proposalLockedError();
  const section = (job.sections ?? []).find((row) => row.id === sectionId);
  if (!section) throw new Error("Section not found");
  if (section.locked) throw proposalLockedError();
  return job;
}

export const listSectionImages = createServerFn({ method: "GET" })
  .middleware([jobViewMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }): Promise<{ images: SectionImageView[] }> => {
    const job = await loadJobForUser(context.userId, data.ref);
    const shopId = await shopIdForActor(context.actorUserId);
    const rows = await listSectionImageRows(sqlQuery(), shopId, job.id);
    return { images: rows.map(toView) };
  });

export const uploadSectionImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) => {
    if (typeof FormData !== "undefined" && input instanceof FormData) {
      const file = input.get("file");
      if (!(file instanceof Blob)) throw new Error("Select an image");
      const text = (key: string) => {
        const value = input.get(key);
        return typeof value === "string" ? value : "";
      };
      const sectionId = Number(text("sectionId"));
      if (!Number.isInteger(sectionId) || sectionId <= 0) throw new Error("Section not found");
      return { file, ref: text("ref"), sectionId, name: text("name") };
    }
    throw new Error("Select an image");
  })
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const shopId = (await shopIdForActor(context.actorUserId)).trim();
    if (!shopId) throw new Error("That image needs a shop.");
    const job = await openSection(context.userId, data.ref, data.sectionId);
    const buf = Buffer.from(await data.file.arrayBuffer());
    await requireCleanUpload(buf);
    const prepared = await prepareSectionImage(buf);
    const q = sqlQuery();
    const oneOff = await countOneOffImages(q, shopId);
    if (!noteImageCountOk(oneOff, NOTE_IMAGE_ONE_OFF_MAX)) {
      throw new Error(`Save up to ${NOTE_IMAGE_ONE_OFF_MAX} images that are not in the library.`);
    }
    const onEstimate = (await countEstimateImages(q, shopId, job.id)) + (await countSectionImages(q, shopId, job.id));
    if (!noteImageCountOk(onEstimate, NOTE_IMAGE_ESTIMATE_MAX)) {
      throw new Error(`An estimate holds up to ${NOTE_IMAGE_ESTIMATE_MAX} images.`);
    }
    const given = "name" in data.file ? String(data.file.name) : "";
    const name = cleanNoteImageName(data.name || given);
    const imageId = await insertShopImage(q, {
      shopId,
      name,
      tags: "",
      defaultSize: "full",
      defaultCaption: "",
      contentType: prepared.contentType,
      byteSize: prepared.bytes.length,
      width: prepared.width,
      height: prepared.height,
      data: prepared.bytes,
      thumb: prepared.thumb,
      thumbType: prepared.thumbType,
      inLibrary: false,
      createdBy: context.actorUserId,
    });
    const id = await insertSectionImage(q, {
      shopId,
      projectId: job.id,
      sectionId: data.sectionId,
      imageId,
    });
    await noteChange(context.actorUserId, "estimate", `{who} added a section image on estimate ${job.number}.`);
    return toView({
      id,
      sectionId: data.sectionId,
      imageId,
      name,
      sortOrder: 0,
      width: prepared.width,
      height: prepared.height,
    });
  });

export const removeSectionImage = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      sectionId: z.number().int().positive(),
      id: z.number().int().positive(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await openSection(context.userId, data.ref, data.sectionId);
    const shopId = await shopIdForActor(context.actorUserId);
    const q = sqlQuery();
    const removed = await removeSectionImageRow(q, shopId, job.id, data.id);
    if (!removed) throw new Error("That image is not on this section.");
    const image = await shopImageFor(q, shopId, removed.imageId);
    if (image && !image.inLibrary) {
      try {
        await deleteShopImage(q, shopId, removed.imageId);
      } catch {
        /* Still used on a note or another section. The link is already gone. */
      }
    }
    await noteChange(context.actorUserId, "estimate", `{who} removed a section image on estimate ${job.number}.`);
    return { ok: true as const };
  });

export const reorderSectionImages = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator((input: unknown) =>
    z.object({
      ref: z.string(),
      sectionId: z.number().int().positive(),
      ids: z.array(z.number().int().positive()).min(1),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.estimateCanEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
    const job = await openSection(context.userId, data.ref, data.sectionId);
    const shopId = await shopIdForActor(context.actorUserId);
    const q = sqlQuery();
    const current = (await listSectionImageRows(q, shopId, job.id))
      .filter((row) => row.sectionId === data.sectionId)
      .map((row) => row.id);
    if (!sameImageIdSet(current, data.ids)) throw new Error("Section not found");
    await orderSectionImages(q, shopId, job.id, data.sectionId, data.ids);
    await noteChange(context.actorUserId, "estimate", `{who} reordered section images on estimate ${job.number}.`);
    return { ok: true as const };
  });
