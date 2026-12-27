import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import type { Query } from "@/lib/accounting-core";
import { authMiddleware } from "@/lib/auth/middleware";
import { assertProposalEditable } from "@/lib/accepted-estimate-lock";
import { noteChange } from "@/lib/changelog";
import { getSql, type Sql } from "@/lib/db";
import { cachedTableExists } from "@/lib/schema-probe";
import { moduleForShelf } from "@/lib/module-files";
import { getModuleFile, putModuleFile } from "@/lib/module-volume";
import { VIEW_ONLY_MESSAGE, canEditJobFiles, canViewJobFiles } from "@/lib/job-explorer-core";
import { guardCallerJobFiles, shopScopeFor } from "@/lib/job-guard";
import type { ShopScope } from "@/lib/job-guard-core";
import {
  SHELF_NOT_FOUND,
  SHELF_VIEW_DENIED,
  isControlled,
  shelfShopId,
  issueShelfFor,
  linkShelfFor,
  listShelfRows,
  obsoleteShelfFor,
  type ShelfListRow,
} from "@/lib/shelf-shop";

export { isControlled };

/** One file, one row. Estimate, job, and Storage are doors onto this table. */
export const DOC_CLASSES = ["Record", "Drawing", "Procedure", "Contract", "Safety", "External"] as const;
export type DocClass = (typeof DOC_CLASSES)[number];

export type ShelfStatus = "draft" | "issued" | "obsolete" | "kept";

export type ShelfFile = {
  id: number;
  filename: string;
  contentType: string;
  size: number;
  docClass: DocClass;
  rev: number;
  status: ShelfStatus;
  pocketId: number | null;
  projectId: number | null;
  fieldJobId: number | null;
  createdBy: string;
  createdAt: string;
  lockedBy: string | null;
};

let ready = false;

/** Folder names on a job pick the class. Photos and mail are records. */
export function classForFolder(name: string): DocClass {
  const n = name.toLowerCase();
  if (/draw|one-line|panel|schedule/.test(n)) return "Drawing";
  if (n.includes("contract")) return "Contract";
  if (n.includes("safety")) return "Safety";
  if (/procedure|method/.test(n)) return "Procedure";
  if (/external|standard|spec/.test(n)) return "External";
  return "Record";
}

async function ensure() {
  if (ready) return;
  const sql = await getSql();
  if (await cachedTableExists(sql.query, "employees")) {
    await sql.query(`
      update shop_files s
      set shop_id = sub.shop_id
      from (
        select distinct on (user_id) user_id, shop_id
        from employees
        where user_id is not null and coalesce(btrim(shop_id), '') <> ''
        order by user_id, active desc, id desc
      ) sub
      where coalesce(btrim(s.shop_id), '') = ''
        and s.user_id = sub.user_id
    `);
    // 0115 misses a row whose user_id is the shop id (sample-owner has no
    // employees.user_id). 0116 does the same fill; this keeps a restart honest
    // if that migration has not been applied yet.
    await sql.query(`
      update shop_files s
      set shop_id = btrim(s.user_id)
      where coalesce(btrim(s.shop_id), '') = ''
        and exists (
          select 1 from employees e
          where btrim(e.shop_id) = btrim(s.user_id)
            and coalesce(btrim(e.shop_id), '') <> ''
        )
    `);
  }
  ready = true;
}

function asClass(value: string): DocClass {
  return (DOC_CLASSES as readonly string[]).includes(value) ? (value as DocClass) : "Record";
}

function asStatus(value: string): ShelfStatus {
  if (value === "draft" || value === "issued" || value === "obsolete" || value === "kept") return value;
  return "kept";
}

type ShelfRow = ShelfListRow;

function asQuery(sql: { query(text: string, params?: unknown[]): Promise<unknown[]> }): Query {
  return ((text: string, params?: unknown[]) => sql.query(text, params)) as Query;
}

function mapRow(r: ShelfRow): ShelfFile {
  return {
    id: Number(r.id),
    filename: r.filename,
    contentType: r.content_type,
    size: Number(r.size) || 0,
    docClass: asClass(r.doc_class),
    rev: Number(r.rev) || 1,
    status: asStatus(r.status),
    pocketId: r.pocket_id ? Number(r.pocket_id) : null,
    projectId: r.project_id ? Number(r.project_id) : null,
    fieldJobId: r.field_job_id ? Number(r.field_job_id) : null,
    createdBy: r.created_by,
    createdAt: String(r.created_at),
    lockedBy: r.locked_by,
  };
}

export async function storeShopFile(opts: {
  userId: string;
  filename: string;
  contentType: string;
  bytes: Buffer;
  docClass?: DocClass;
  pocketId?: number | null;
  projectId?: number | null;
  fieldJobId?: number | null;
  supersedesId?: number | null;
  maxBytes?: number;
  home?: string;
  shopId?: string;
  /** Use the caller's connection. The request path leaves this unset. */
  sql?: Sql;
  /**
   * Receipt photos land on the job after the bid is accepted. Proposal uploads
   * leave this unset and are refused.
   */
  keepOnAcceptedJob?: boolean;
}): Promise<number> {
  if (!opts.sql) await ensure();
  const max = opts.maxBytes ?? 16 * 1024 * 1024;
  if (!opts.bytes.length) throw new Error("Empty file");
  if (opts.bytes.length > max) throw new Error("File is over the shelf limit");
  let shopId = shelfShopId(opts.shopId, (opts.shopId ?? "").trim() ? "" : await shopIdFor(opts.userId));
  const docClass = opts.docClass ?? "Record";
  const controlled = isControlled(docClass);
  let rev = controlled ? 1 : 0;
  if (opts.supersedesId) {
    const sql = await getSql();
    const prior = await sql.query<{ rev: number; doc_class: string }>(
      `select rev, doc_class from shop_files where id = $1 and user_id = $2 and shop_id = $3`,
      [opts.supersedesId, opts.userId, shopId],
    );
    if (!prior[0]) throw new Error("Nothing to revise");
    if (!isControlled(prior[0].doc_class)) throw new Error("Records are not revised. Add another record.");
    rev = Number(prior[0].rev) + 1;
  }
  const status: ShelfStatus = controlled ? "draft" : "kept";
  const name = opts.filename.replace(/[/\\]/g, "").slice(0, 180) || "file";
  const sql = opts.sql ?? (await getSql());
  const moduleId = moduleForShelf({ fieldJobId: opts.fieldJobId });
  if (opts.fieldJobId) {
    const jobShop = await sql.query<{ shop_id: string | null }>(`select shop_id from field_jobs where id = $1`, [opts.fieldJobId]);
    const fromJob = (jobShop[0]?.shop_id || "").trim();
    if (fromJob) shopId = fromJob;
  }
  if (!shopId.trim()) throw new Error(opts.fieldJobId ? "That job has no shop." : "A file needs a shop.");
  if (opts.projectId != null && !opts.keepOnAcceptedJob) {
    const parent = await sql.query<{ status: string; bid_state: string | null }>(
      `select status, bid_state from projects where id = $1`,
      [opts.projectId],
    );
    if (parent[0]) assertProposalEditable(parent[0].status, parent[0].bid_state);
  }
  const put = await putModuleFile(sql, { moduleId, shopId, bytes: opts.bytes });
  const inserted = await sql.query<{ id: number }>(
    `insert into shop_files (
       user_id, filename, content_type, size, data, doc_class, rev, status,
       pocket_id, project_id, field_job_id, supersedes_id, created_by, host_id, sha256, moved_at, shop_id,
       volume_id, volume_shop
     ) values ($1,$2,$3,$4,null,$5,$6,$7,$8,$9,$10,$11,$1,$12,$13,$14,$15,$16,$17)
     returning id`,
    [
      opts.userId,
      name,
      opts.contentType || "application/octet-stream",
      opts.bytes.length,
      docClass,
      rev,
      status,
      opts.pocketId ?? null,
      opts.projectId ?? null,
      opts.fieldJobId ?? null,
      opts.supersedesId ?? null,
      put.id,
      put.sha256,
      new Date().toISOString(),
      shopId,
      put.volumeId,
      shopId,
    ],
  );
  const id = Number(inserted[0]?.id);
  if (!id) throw new Error("Could not store the file");
  const mark = controlled ? `${docClass} rev ${rev}` : docClass;
  await noteChange(
    opts.userId,
    "file",
    `{who} stored ${name} (${mark}) on the shelf${opts.home ? ` for ${opts.home}` : ""}.`,
  );
  return id;
}

export async function readShopFile(
  scope: ShopScope,
  id: number,
): Promise<{ filename: string; contentType: string; bytes: Buffer } | null> {
  await ensure();
  const sql = await getSql();
  const rows = await sql.query<{
    filename: string;
    content_type: string;
    data: Buffer | Uint8Array | null;
    host_id: string | null;
    volume_id: number | null;
    volume_shop: string | null;
    field_job_id: number | null;
    shop_id: string | null;
  }>(
    `select filename, content_type, data, host_id, volume_id, volume_shop, field_job_id, shop_id from shop_files
     where id = $1 and ($2::boolean or shop_id = $3)`,
    [id, Boolean(scope.bypass), scope.shopId],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.volume_id && row.volume_shop) {
    if (!row.host_id) return null;
    const bytes = await getModuleFile(sql, {
      moduleId: moduleForShelf({ fieldJobId: row.field_job_id }),
      volumeId: Number(row.volume_id),
      shopId: row.volume_shop,
      callerShopId: scope.shopId,
      id: row.host_id,
      bypass: scope.bypass === true,
    });
    return { filename: row.filename, contentType: row.content_type, bytes };
  }
  if (row.host_id) {
    const token = (process.env.FILES_HOST_TOKEN || "").trim();
    if (!token) throw new Error("Files host token is not set on the desk.");
    const { dropHost, cleanHostId } = await import("@/lib/job-file-move-core");
    const url = (process.env.FILES_HOST_URL || "https://files.crok.us.com").replace(/\/$/, "");
    const bytes = await dropHost(url, token).get(cleanHostId(row.host_id));
    if (!bytes) return null;
    return { filename: row.filename, contentType: row.content_type, bytes };
  }
  if (!row.data) return null;
  return {
    filename: row.filename,
    contentType: row.content_type,
    bytes: Buffer.from(row.data),
  };
}


export async function listShopFilesForProject(userId: string, projectId: number): Promise<ShelfFile[]> {
  await ensure();
  const scope = await shopScopeFor(userId);
  const sql = await getSql();
  const rows = await sql.query<ShelfRow>(
    `select id, filename, content_type, size, doc_class, rev, status, pocket_id, project_id, field_job_id, created_by, created_at, locked_by
     from shop_files where user_id = $1 and project_id = $2 and ($3::boolean or shop_id = $4) order by id`,
    [userId, projectId, Boolean(scope.bypass), scope.shopId],
  );
  return rows.map(mapRow);
}

/** Drafts can be removed. Issued and kept files stay so the record is intact. */
export async function removeShopFile(userId: string, id: number): Promise<void> {
  await ensure();
  const scope = await shopScopeFor(userId);
  const sql = await getSql();
  const rows = await sql.query<{ status: string; filename: string }>(
    `select status, filename from shop_files where id = $1 and user_id = $2 and ($3::boolean or shop_id = $4)`,
    [id, userId, Boolean(scope.bypass), scope.shopId],
  );
  if (!rows[0]) throw new Error(SHELF_NOT_FOUND);
  const linked = await sql.query<{ status: string; bid_state: string | null }>(
    `select p.status, p.bid_state from shop_files s join projects p on p.id = s.project_id
      where s.id = $1 limit 1`,
    [id],
  );
  if (linked[0]) assertProposalEditable(linked[0].status, linked[0].bid_state);
  if (rows[0].status !== "draft") {
    throw new Error("Issued and kept files stay. Mark an issued file obsolete.");
  }
  await sql.query(
    `delete from shop_files where id = $1 and user_id = $2 and ($3::boolean or shop_id = $4)`,
    [id, userId, Boolean(scope.bypass), scope.shopId],
  );
  await noteChange(userId, "file", `{who} removed draft ${rows[0].filename} from the shelf.`);
}

/** Estimate attachment read. The project is the caller's, and the shelf row is on their shop. */
export async function readOwnedShelf(
  userId: string,
  projectId: number,
  id: number,
): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
  await ensure();
  const scope = await shopScopeFor(userId);
  const sql = await getSql();
  const owned = await sql.query<{ id: number }>(
    `select id from shop_files where id = $1 and user_id = $2 and project_id = $3 and ($4::boolean or shop_id = $5)`,
    [id, userId, projectId, Boolean(scope.bypass), scope.shopId],
  );
  if (!owned[0]) throw new Error(SHELF_NOT_FOUND);
  const file = await readShopFile(scope, id);
  if (!file) throw new Error(SHELF_NOT_FOUND);
  return file;
}

export const listShelf = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    if (!canViewJobFiles(me)) throw new Error(SHELF_VIEW_DENIED);
    await ensure();
    const sql = await getSql();
    const scope = await shopScopeFor(context.userId);
    const rows = await listShelfRows(asQuery(sql), scope, { canView: true });
    return rows.map(mapRow);
  });

export const storeShelf = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      filename: z.string().min(1).max(180),
      contentType: z.string().max(120).optional(),
      base64: z.string().min(1),
      docClass: z.enum(DOC_CLASSES).optional(),
      pocketId: z.number().int().positive().optional(),
      fieldJobId: z.number().int().positive().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    if (data.fieldJobId && !canEditJobFiles(await shopAccessFor(context.userId))) throw new Error(VIEW_ONLY_MESSAGE);
    const bytes = Buffer.from(data.base64, "base64");
    if (data.fieldJobId) {
      await ensure();
      const sql = await getSql();
      await guardCallerJobFiles(context.userId, sql, { jobId: data.fieldJobId }, { job: "Job not found" });
    }
    await storeShopFile({
      userId: context.userId,
      filename: data.filename,
      contentType: data.contentType || "application/octet-stream",
      bytes,
      docClass: data.docClass ?? "Record",
      pocketId: data.pocketId,
      fieldJobId: data.fieldJobId,
      maxBytes: 100 * 1024 * 1024,
    });
    return { ok: true as const };
  });

export const linkShelf = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), fieldJobId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canEditJobFiles(me)) throw new Error(VIEW_ONLY_MESSAGE);
    await ensure();
    const sql = await getSql();
    const scope = await shopScopeFor(context.userId);
    await guardCallerJobFiles(context.userId, sql, { jobId: data.fieldJobId }, { job: "Job not found" });
    const linked = await linkShelfFor(asQuery(sql), scope, { canEdit: true }, data.id, data.fieldJobId);
    await noteChange(
      context.userId,
      "file",
      `{who} linked ${linked.filename} to job ${linked.number}. Same file, not a copy.`,
    );
    return { ok: true as const };
  });

export const issueShelf = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canEditJobFiles(me)) throw new Error(VIEW_ONLY_MESSAGE);
    await ensure();
    const sql = await getSql();
    const scope = await shopScopeFor(context.userId);
    const issued = await issueShelfFor(asQuery(sql), scope, { canEdit: true }, context.userId, data.id);
    await noteChange(
      context.userId,
      "file",
      `{who} issued ${issued.filename} ${issued.docClass} rev ${issued.rev}.`,
    );
    return { ok: true as const };
  });

export const obsoleteShelf = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canEditJobFiles(me)) throw new Error(VIEW_ONLY_MESSAGE);
    await ensure();
    const sql = await getSql();
    const scope = await shopScopeFor(context.userId);
    const marked = await obsoleteShelfFor(asQuery(sql), scope, { canEdit: true }, data.id);
    await noteChange(
      context.userId,
      "file",
      `{who} marked ${marked.filename} ${marked.docClass} rev ${marked.rev} obsolete.`,
    );
    return { ok: true as const };
  });
