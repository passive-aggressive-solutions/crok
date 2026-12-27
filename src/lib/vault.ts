import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { shopScopeFor } from "@/lib/job-guard";
import { VAULT_FEATURE } from "@/lib/module-files";
import { getModuleFile, putModuleFile } from "@/lib/module-volume";
import {
  checkoutVaultFor,
  listVaultRows,
  todayVaultRows,
  vaultFileLocation,
  type VaultScope,
} from "@/lib/vault-shop";

export const VAULT_MAX_BYTES = 100 * 1024 * 1024;

export type VaultFile = {
  id: number;
  filename: string;
  contentType: string;
  size: number;
  jobRef: string;
  note: string;
  pocketId: number | null;
  pocketLabel: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
  lockedBy: string | null;
  lockedByName: string | null;
  lockedAt: string | null;
  lastMove: "out" | "in" | null;
  lastMoveBy: string | null;
  lastMoveByName: string | null;
  lastMoveAt: string | null;
  mineToday: boolean;
};

function yearTzDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function label(name: string | null | undefined, email: string | null | undefined, id: string | null | undefined) {
  const n = (name || "").trim();
  if (n) return n;
  const local = (email || "").split("@")[0];
  if (local) return local;
  if (id === "dev-user") return "Dev";
  return "Unknown";
}

async function vaultScope(userId: string): Promise<VaultScope> {
  const base = await shopScopeFor(userId);
  return { userId, users: base.users, bypass: base.bypass };
}

function asQuery(sql: Awaited<ReturnType<typeof getSql>>) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []);
}

async function mapRows(
  sql: Awaited<ReturnType<typeof getSql>>,
  userId: string,
  scope: VaultScope,
): Promise<VaultFile[]> {
  const today = yearTzDate();
  const rows = await listVaultRows(asQuery(sql), scope);
  return rows.map((r) => {
    const stamp = String(r.updated_at).slice(0, 10);
    const mine = r.created_by === userId || r.updated_by === userId;
    const lastMove = r.last_move === "out" || r.last_move === "in" ? r.last_move : null;
    return {
      id: Number(r.id),
      filename: r.filename,
      contentType: r.content_type,
      size: Number(r.size),
      jobRef: r.job_ref || "",
      note: r.note || "",
      pocketId: r.pocket_id ? Number(r.pocket_id) : null,
      pocketLabel: r.pocket_label || null,
      createdBy: r.created_by,
      createdByName: label(r.created_name, r.created_email, r.created_by),
      createdAt: String(r.created_at),
      updatedBy: r.updated_by,
      updatedByName: label(r.updated_name, r.updated_email, r.updated_by),
      updatedAt: String(r.updated_at),
      lockedBy: r.locked_by,
      lockedByName: r.locked_by ? label(r.locked_name, r.locked_email, r.locked_by) : null,
      lockedAt: r.locked_at ? String(r.locked_at) : null,
      lastMove,
      lastMoveBy: r.last_move_by,
      lastMoveByName: r.last_move_by ? label(r.last_move_name, r.last_move_email, r.last_move_by) : null,
      lastMoveAt: r.last_move_at ? String(r.last_move_at) : null,
      mineToday: mine && stamp === today,
    };
  });
}

async function record(
  sql: Awaited<ReturnType<typeof getSql>>,
  fileId: number,
  action: "store" | "out" | "in",
  userId: string,
) {
  await sql.query(`insert into vault_events (file_id, action, user_id) values ($1,$2,$3)`, [
    fileId,
    action,
    userId,
  ]);
}

export const listVault = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    return mapRows(sql, context.userId, await vaultScope(context.userId));
  });

export const uploadVault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      filename: z.string().min(1).max(180),
      contentType: z.string().max(120).optional(),
      base64: z.string().min(1),
      jobRef: z.string().max(40).optional(),
      note: z.string().max(400).optional(),
      pocketId: z.number().int().positive().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const raw = Buffer.from(data.base64, "base64");
    if (raw.length > VAULT_MAX_BYTES) throw new Error("100 MB max per file.");
    const sql = await getSql();
    const scope = await vaultScope(context.userId);
    const shop = await shopScopeFor(context.userId);
    const put = await putModuleFile(sql, { moduleId: "storage", shopId: shop.shopId, bytes: raw, feature: VAULT_FEATURE });
    const inserted = await sql.query<{ id: number }>(
      `insert into vault_files
        (user_id, created_by, updated_by, filename, content_type, size, data, job_ref, note, pocket_id, volume_id, volume_key, shop_id)
       values ($1,$1,$1,$2,$3,$4,null,$5,$6,$7,$8,$9,$10)
       returning id`,
      [
        context.userId,
        data.filename.replace(/[/\\]/g, "").slice(0, 180),
        data.contentType || "application/octet-stream",
        raw.length,
        data.jobRef || "",
        data.note || "",
        data.pocketId ?? null,
        put.volumeId,
        put.id,
        shop.shopId,
      ],
    );
    const id = Number(inserted[0]?.id);
    if (id) await record(sql, id, "store", context.userId);
    const filename = data.filename.replace(/[/\\]/g, "").slice(0, 180);
    await noteChange(context.userId, "file", `{who} stored ${filename} in the vault.`);
    return mapRows(sql, context.userId, scope);
  });

export const checkoutVault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive(), take: z.boolean() }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const scope = await vaultScope(context.userId);
    const { filename } = await checkoutVaultFor(asQuery(sql), scope, data.id, data.take);
    await noteChange(
      context.userId,
      "file",
      data.take ? `{who} checked out ${filename}.` : `{who} checked in ${filename}.`,
    );
    return mapRows(sql, context.userId, scope);
  });

export const todayPack = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    const today = yearTzDate();
    const scope = await vaultScope(context.userId);
    const rows = await todayVaultRows(asQuery(sql), scope, today);
    return {
      day: today,
      files: await Promise.all(rows.map(async (r) => {
        let buf = r.data ? Buffer.from(r.data) : Buffer.alloc(0);
        if (!buf.length) {
          try {
            const hit = await vaultFileLocation(asQuery(sql), scope, Number(r.id));
            if (hit?.volume_key && hit.volume_id && hit.shop_id) {
              const caller = await shopScopeFor(context.userId);
              buf = Buffer.from(await getModuleFile(sql, {
                moduleId: "storage",
                volumeId: Number(hit.volume_id),
                shopId: hit.shop_id,
                callerShopId: caller.shopId,
                id: hit.volume_key,
                bypass: caller.bypass,
              }));
            }
          } catch (err) {
            if (err instanceof Error && /another shop|no shop/.test(err.message)) throw err;
          }
        }
        return {
          id: Number(r.id),
          filename: r.filename,
          contentType: r.content_type,
          base64: buf.toString("base64"),
        };
      })),
    };
  });
