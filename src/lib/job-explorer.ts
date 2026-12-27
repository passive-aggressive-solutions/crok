/**
 * Job files explorer server functions. Every one runs authMiddleware (signed-in
 * session), then the Job role grant (view to read, edit/admin to change), then
 * the shop guard: the job, file, or folder has to belong to the caller's shop.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { getSql, type Sql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { ensureFieldJobs } from "@/lib/field-jobs";
import { VIEW_ONLY_MESSAGE, canEditJobFiles, canViewJobFiles } from "@/lib/job-explorer-core";
import * as ops from "@/lib/job-explorer-ops";
import { PURGE_DENIED, canPurgeTrash, purgeAt, trashDays } from "@/lib/folder-trash-core";
import { guardCallerJobFiles, shopScopeFor } from "@/lib/job-guard";

const GONE_FILE = "Some of those files are gone. Refresh and try again.";
const GONE_FOLDER = "That folder is gone. Refresh and try again.";

const TRASH_DAYS = () => trashDays(process.env.CROK_TRASH_DAYS);

async function editor(userId: string): Promise<Sql> {
  const me = await shopAccessFor(userId);
  if (!canEditJobFiles(me)) throw new Error(VIEW_ONLY_MESSAGE);
  const sql = await getSql();
  await ensureFieldJobs(sql);
  return sql;
}

async function jobNumber(sql: Sql, jobId: number) {
  const rows = await sql.query<{ number: string }>(`select number from field_jobs where id = $1`, [jobId]);
  return rows[0]?.number ?? String(jobId);
}

const ids = z.array(z.number().int().positive()).min(1).max(500);
const mode = z.enum(["cut", "copy"]);

/** What the explorer may do for this person: drives toolbar state. */
export const jobFilesRights = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const days = await ops.shopTrashDays(sql, shopId, TRASH_DAYS());
    return { view: canViewJobFiles(me), edit: canEditJobFiles(me), purge: canPurgeTrash(me, "job"), trashDays: days, shopId };
  });

export const pasteJobItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        mode,
        fileIds: z.array(z.number().int().positive()).max(500),
        folderIds: z.array(z.number().int().positive()).max(50),
        targetJobId: z.number().int().positive(),
        targetFolderId: z.number().int().positive().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await editor(context.userId);
    const scope = await guardCallerJobFiles(context.userId, sql, { jobId: data.targetJobId }, { job: "Job not found" });
    if (data.fileIds.length) {
      await guardCallerJobFiles(context.userId, sql, { fileIds: data.fileIds }, { file: GONE_FILE });
    }
    if (data.folderIds.length) {
      await guardCallerJobFiles(context.userId, sql, { folderIds: data.folderIds }, { folder: GONE_FOLDER });
    }
    if (data.targetFolderId != null) {
      await guardCallerJobFiles(
        context.userId,
        sql,
        { folderIds: [data.targetFolderId], belongsToJob: data.targetJobId },
        { job: "Job not found", folder: GONE_FOLDER },
      );
    }
    let files = 0;
    if (data.fileIds.length) {
      if (data.targetFolderId == null) throw new Error("Files go in a folder. Open a folder, then paste.");
      const r = await ops.pasteFiles(sql, context.userId, {
        fileIds: data.fileIds,
        targetFolderId: data.targetFolderId,
        mode: data.mode,
        targetJobId: data.targetJobId,
        scope,
      });
      files = r.count;
    }
    for (const folderId of data.folderIds) {
      await ops.pasteFolder(sql, context.userId, {
        folderId,
        targetJobId: data.targetJobId,
        targetFolderId: data.targetFolderId,
        mode: data.mode,
        scope,
      });
    }
    const n = files + data.folderIds.length;
    if (n) {
      await noteChange(
        context.userId,
        "job",
        `{who} ${data.mode === "cut" ? "moved" : "copied"} ${n === 1 ? "1 item" : `${n} items`} into job ${await jobNumber(sql, data.targetJobId)}.`,
      );
    }
    return { ok: true as const, files, folders: data.folderIds.length };
  });

export const renameJobFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ fileIds: ids, name: z.string().min(1).max(240) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await editor(context.userId);
    await guardCallerJobFiles(context.userId, sql, { fileIds: data.fileIds }, { file: GONE_FILE });
    const r = await ops.renameFiles(sql, context.userId, data);
    if (r.from) await noteChange(context.userId, "job", `{who} renamed ${r.from} to ${r.name}.`);
    return { ok: true as const, name: r.name };
  });

export const renameJobFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ folderId: z.number().int().positive(), name: z.string().min(1).max(200) }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await editor(context.userId);
    await guardCallerJobFiles(context.userId, sql, { folderIds: [data.folderId] }, { folder: GONE_FOLDER });
    const r = await ops.renameFolder(sql, data);
    await noteChange(context.userId, "job", `{who} renamed the ${r.from} folder to ${r.name} on job ${await jobNumber(sql, r.jobId)}.`);
    return { ok: true as const, name: r.name };
  });

export const deleteJobItems = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        fileIds: z.array(z.number().int().positive()).max(500),
        folderIds: z.array(z.number().int().positive()).max(50),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await editor(context.userId);
    if (data.fileIds.length) await guardCallerJobFiles(context.userId, sql, { fileIds: data.fileIds }, { file: GONE_FILE });
    if (data.folderIds.length) await guardCallerJobFiles(context.userId, sql, { folderIds: data.folderIds }, { folder: GONE_FOLDER });
    let files = 0;
    if (data.fileIds.length) files = (await ops.deleteFiles(sql, context.userId, { fileIds: data.fileIds })).count;
    const names: string[] = [];
    for (const folderId of data.folderIds) names.push((await ops.deleteFolder(sql, context.userId, { folderId })).name);
    const bits = [files ? `${files} file${files === 1 ? "" : "s"}` : "", names.length ? `the ${names.join(", ")} folder${names.length === 1 ? "" : "s"}` : ""].filter(Boolean);
    if (bits.length) await noteChange(context.userId, "job", `{who} moved ${bits.join(" and ")} to the job files Trash.`);
    return { ok: true as const };
  });

export const newJobFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ jobId: z.number().int().positive(), parentId: z.number().int().positive().nullable(), name: z.string().min(1).max(200) })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await editor(context.userId);
    await guardCallerJobFiles(
      context.userId,
      sql,
      {
        jobId: data.jobId,
        ...(data.parentId != null ? { folderIds: [data.parentId], belongsToJob: data.jobId } : {}),
      },
      { job: "Job not found", folder: GONE_FOLDER },
    );
    const r = await ops.newFolder(sql, data);
    await noteChange(context.userId, "job", `{who} added the ${r.name} folder on job ${await jobNumber(sql, data.jobId)}.`);
    return { ok: true as const, ...r };
  });

async function viewer(userId: string) {
  const me = await shopAccessFor(userId);
  if (!canViewJobFiles(me)) throw new Error("Your role cannot see job files.");
  const sql = await getSql();
  await ensureFieldJobs(sql);
  return { me, sql };
}

/** Trash for one job (or every job): who deleted what, when, and when it goes for good. */
export const jobTrash = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ jobId: z.number().int().positive().optional() }).parse(input ?? {}))
  .handler(async ({ context, data }) => {
    const { sql } = await viewer(context.userId);
    const scope = data.jobId != null
      ? await guardCallerJobFiles(context.userId, sql, { jobId: data.jobId }, { job: "Job not found" })
      : await shopScopeFor(context.userId);
    const days = await ops.shopTrashDays(sql, scope.shopId, TRASH_DAYS());
    await ops.purgeExpired(sql, days, new Date(), scope);
    const rows = await ops.listTrash(sql, { jobId: data.jobId, scope });
    const ids = [...new Set(rows.map((r) => r.deletedBy).filter(Boolean))];
    const people = ids.length
      ? await sql.query<{ id: string; name: string | null; email: string | null }>(`select id, name, email from "user" where id = any($1::text[])`, [ids])
      : [];
    const who = new Map(people.map((p) => [p.id, p.name || p.email || "Someone"]));
    return rows.map((r) => ({ ...r, by: who.get(r.deletedBy) ?? "Someone", purgeAt: purgeAt(r.deletedAt, days).toISOString() }));
  });

const batch = z.object({ batch: z.string().uuid(), grantId: z.string().max(80).optional() });

export const restoreJobTrash = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ batch: z.string().uuid(), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const sql = await editor(context.userId);
    await guardCallerJobFiles(context.userId, sql, { batch: data.batch });
    const { value: r, proof } = await inShopTransaction(async (q) => {
      const tx = { query: <T,>(text: string, params?: unknown[]) => q<T>(text, params) };
      return commitMajorStep(q, context.userId, "files.restore", data.grantId ?? "", process.env, data.batch, () =>
        ops.restoreTrash(tx, data),
      );
    });
    await noteChange(context.userId, "job", `{who} restored ${r.name} from Trash on job ${await jobNumber(sql, r.jobId)}.`);
    return { ok: true as const, ...r, proof };
  });

export const setJobTrashRetention = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ days: z.number().int().min(1).max(3650), grantId: z.string().max(80).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canPurgeTrash(me, "job")) throw new Error(PURGE_DENIED);
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    await ensureFieldJobs(sql);
    const { proof } = await inShopTransaction(async (q) => {
      const ready = await q<{ t: string | null }>(`select to_regclass('public.job_trash_policy')::text as t`);
      if (!ready[0]?.t) throw new Error("Trash retention is not ready. Run the update, then try again.");
      return commitMajorStep(q, context.userId, "files.retention", data.grantId ?? "", process.env, shopId, async () => {
        await q(
          `insert into job_trash_policy (shop_id, days, updated_by, updated_at)
           values ($1, $2, $3, now())
           on conflict (shop_id) do update set days = excluded.days, updated_by = excluded.updated_by, updated_at = now()`,
          [shopId, data.days, context.userId],
        );
        return { days: data.days };
      });
    });
    await noteChange(context.userId, "job", `{who} set Trash retention to ${data.days} days.`);
    return { days: data.days, proof };
  });

export const purgeJobTrash = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => batch.parse(input))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canPurgeTrash(me, "job")) throw new Error(PURGE_DENIED);
    const sql = await getSql();
    await ensureFieldJobs(sql);
    const scope = await guardCallerJobFiles(context.userId, sql, { batch: data.batch });
    const { value: r, proof } = await inShopTransaction(async (q) => {
      const tx = { query: <T,>(text: string, params?: unknown[]) => q<T>(text, params) };
      return commitMajorStep(q, context.userId, "files.purge", data.grantId ?? "", process.env, data.batch, () =>
        ops.purgeTrash(tx, { batch: data.batch, scope }),
      );
    });
    await noteChange(context.userId, "job", `{who} permanently deleted ${r.name} from Trash on job ${await jobNumber(sql, r.jobId)}.`);
    return { ok: true as const, name: r.name, proof };
  });
