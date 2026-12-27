import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { softwareDataMiddleware } from "@/lib/module-access";
import { getSql } from "@/lib/db";
import { assertCanManageSoftware, type SoftwareActor } from "./software-core.ts";
import {
  beginSoftwareUpload,
  downloadOfficialRelease,
  loadSoftwareDesk,
  openSoftwareDownload,
  receiveSoftwareChunk,
  removeSoftwareFile,
  removeSoftwareItem,
  saveSoftwareItem,
  setSoftwareStatus,
  acceptSoftwareBytes,
} from "./software-store.ts";

async function actorFor(userId: string): Promise<{ actor: SoftwareActor; shopId: string }> {
  const me = await shopAccessFor(userId);
  const shopId = await shopIdFor(userId);
  return {
    shopId,
    actor: { role: me.role, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
  };
}

const draftSchema = z.object({
  id: z.number().int().positive().nullable(),
  name: z.string().trim().min(1).max(120),
  vendor: z.string().trim().max(120),
  platform: z.enum(["windows", "linux", "both"]),
  version: z.string().trim().max(80),
  category: z.enum(["utilities", "engineering", "networking", "office", "security", "media"]),
  licenseKind: z.enum(["open_source", "freeware", "licensed"]),
  licenseName: z.string().trim().max(80),
  homepageUrl: z.string().trim().max(300),
  description: z.string().trim().max(500),
  notes: z.string().trim().max(2000),
  roles: z.array(z.string().trim().min(1).max(40)).max(40),
});

export const getSoftwareDesk = createServerFn({ method: "GET" })
  .middleware([softwareDataMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    return loadSoftwareDesk(sql, actor, shopId, context.userId);
  });

export const saveSoftwareItemFn = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) => draftSchema.parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    return saveSoftwareItem(sql, actor, shopId, context.userId, data);
  });

export const archiveSoftwareItem = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.number().int().positive(), status: z.enum(["current", "archived"]) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    await setSoftwareStatus(sql, actor, shopId, data.id, data.status);
    return { ok: true as const };
  });

export const deleteSoftwareItem = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    await removeSoftwareItem(sql, actor, shopId, data.id);
    return { ok: true as const };
  });

export const deleteSoftwareFile = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    await removeSoftwareFile(sql, actor, shopId, data.id);
    return { ok: true as const };
  });

export const startSoftwareUpload = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        itemId: z.number().int().positive(),
        filename: z.string().min(1).max(240),
        totalBytes: z.number().int().positive(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    return beginSoftwareUpload(sql, actor, shopId, context.userId, data);
  });

export const putSoftwareChunk = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        uploadId: z.string().min(8).max(40),
        offset: z.number().int().nonnegative(),
        base64: z.string().min(1),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    const bytes = Buffer.from(data.base64, "base64");
    return receiveSoftwareChunk(sql, actor, shopId, context.userId, {
      uploadId: data.uploadId,
      offset: data.offset,
      bytes,
    });
  });

export const fetchSoftwareFile = createServerFn({ method: "POST" })
  .middleware([softwareDataMiddleware])
  .validator((input: unknown) =>
    z.object({ itemId: z.number().int().positive(), url: z.string().trim().min(8).max(500) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const { actor, shopId } = await actorFor(context.userId);
    assertCanManageSoftware(actor);
    const item = await sql.query<{ slug: string }>(
      `select slug from software_item where id = $1 and shop_id = $2`,
      [data.itemId, shopId],
    );
    const slug = item[0]?.slug ?? "";
    if (!slug) throw new Error("That address is not an official download host. Nothing was fetched.");
    const got = await downloadOfficialRelease({ slug, url: data.url });
    return acceptSoftwareBytes(sql, {
      actor,
      shopId,
      userId: context.userId,
      itemId: data.itemId,
      filename: filenameFromUrl(data.url),
      bytes: got.bytes,
      checksumNote: got.checksumNote,
    });
  });

function filenameFromUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const last = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "");
    return last || "download";
  } catch {
    return "download";
  }
}
