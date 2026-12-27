import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { getSql, type Sql } from "@/lib/db";
import { putModuleFile } from "@/lib/module-volume";
import { noteChange } from "@/lib/changelog";
import {
  addIndustryFile,
  SEED_FILE_MAX_BYTES,
  canConfigureSeeds,
  starterContentType,
  starterFileName,
  parseCodeLines,
  removeIndustryFile,
  resetIndustry,
  saveIndustryCodes,
  saveIndustryDocs,
  saveIndustryFolders,
  seedsFor,
  seedTablesReady,
  SeedError,
  type Query,
} from "@/lib/industry-seeds-core";

/**
 * New-job industry seeds (cost codes and starter documents per industry). Every function is
 * signed in (authMiddleware) and scoped to the caller's shop; changing seeds needs the owner,
 * an admin or a developer.
 */

const NOT_READY = "Industry seeds are not set up on this deployment yet. They are created when this change reaches production.";
const Industry = z.string().trim().min(1).max(200);

async function seedReader(userId: string) {
  const [shopId, sql] = await Promise.all([shopIdFor(userId), getSql()]);
  const q: Query = (text, params) => sql.query(text, params);
  if (!(await seedTablesReady(q))) throw new Error(NOT_READY);
  return { shopId, q };
}

async function seedEditor(userId: string) {
  const me = await shopAccessFor(userId);
  if (!canConfigureSeeds(me)) throw new Error("Only the owner or an admin can change industry setup.");
  return seedReader(userId);
}

function friendly(err: unknown): never {
  if (err instanceof SeedError) throw new Error(err.message);
  throw err;
}

export const getIndustrySeeds = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ industry: Industry }).parse(input))
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedReader(context.userId);
    const me = await shopAccessFor(context.userId);
    const seeds = await seedsFor(q, shopId, data.industry);
    return { ...seeds, canEdit: canConfigureSeeds(me) };
  });

export const saveIndustrySeedCodes = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ industry: Industry, text: z.string().max(40000) }).parse(input))
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedEditor(context.userId);
    let codes;
    try {
      codes = parseCodeLines(data.text);
    } catch (err) {
      friendly(err);
    }
    const n = await saveIndustryCodes(q, shopId, data.industry, codes).catch(friendly);
    await noteChange(context.userId, "job", `{who} set ${n} standard cost codes for new ${data.industry} jobs.`);
    return { count: n };
  });

export const saveIndustrySeedDocs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      industry: Industry,
      docs: z.array(z.object({ folder: z.string().max(200), filename: z.string().max(200), body: z.string().max(20000) })).max(50),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedEditor(context.userId);
    const n = await saveIndustryDocs(q, shopId, data.industry, data.docs).catch(friendly);
    await noteChange(context.userId, "job", `{who} set ${n} seed documents for new ${data.industry} jobs.`);
    return { count: n };
  });

/** Template bytes go to the job volume. The template row keeps only the host id. */
export async function storeIndustrySeedOnVolume(sql: Sql, shopId: string, bytes: Buffer) {
  if (!bytes.length) throw new Error("That file is empty.");
  if (bytes.length > SEED_FILE_MAX_BYTES) throw new Error("A starter file is up to 16 MB.");
  return putModuleFile(sql, { moduleId: "job", shopId, bytes });
}

export const uploadIndustrySeedFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    if (typeof FormData !== "undefined" && input instanceof FormData) {
      const file = input.get("file");
      if (!(file instanceof Blob)) throw new Error("Select a file");
      const industry = String(input.get("industry") ?? "");
      const folder = String(input.get("folder") ?? "");
      return { file, industry: Industry.parse(industry), folder };
    }
    throw new Error("Select a file");
  })
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedEditor(context.userId);
    let name = "";
    let contentType = "";
    try {
      name = starterFileName("name" in data.file ? String(data.file.name) : "");
      contentType = starterContentType(data.file.type);
    } catch (err) {
      friendly(err);
    }
    const bytes = Buffer.from(await data.file.arrayBuffer());
    if (!bytes.length) throw new Error("That file is empty.");
    if (bytes.length > SEED_FILE_MAX_BYTES) throw new Error("A starter file is up to 16 MB.");
    const sql = await getSql();
    const put = await storeIndustrySeedOnVolume(sql, shopId, bytes);
    await addIndustryFile(q, shopId, data.industry, {
      folder: data.folder,
      filename: name,
      contentType,
      size: bytes.length,
      hostId: put.id,
      sha256: put.sha256,
      volumeId: put.volumeId,
    }).catch(friendly);
    await noteChange(context.userId, "job", `{who} added starter file ${name} for new ${data.industry} jobs.`);
    return { ok: true as const };
  });

export const removeIndustrySeedFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ industry: Industry, folder: z.string().max(200), filename: z.string().max(200) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedEditor(context.userId);
    await removeIndustryFile(q, shopId, data.industry, data.folder, data.filename).catch(friendly);
    await noteChange(context.userId, "job", `{who} removed starter file ${data.filename} for new ${data.industry} jobs.`);
    return { ok: true as const };
  });

export const saveIndustrySeedFolders = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      industry: Industry,
      folders: z.array(z.object({
        name: z.string().max(200),
        locked: z.boolean(),
        from: z.string().max(200).optional(),
      })).max(40),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedEditor(context.userId);
    const n = await saveIndustryFolders(q, shopId, data.industry, data.folders).catch(friendly);
    await noteChange(context.userId, "job", `{who} set ${n} folders for new ${data.industry} jobs.`);
    return { count: n };
  });

export const resetIndustrySeeds = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ industry: Industry }).parse(input))
  .handler(async ({ context, data }) => {
    const { shopId, q } = await seedEditor(context.userId);
    await resetIndustry(q, shopId, data.industry).catch(friendly);
    return { ok: true };
  });
