import { cfAccessHeaders } from "@/lib/cf-access";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { shopAccessFor } from "@/lib/access";
import { noteChange } from "@/lib/changelog";
import { isUploader } from "@/lib/groups";
import { isSealedMagic } from "@/lib/drop-magic";
import { FileScanError } from "@/lib/file-scan";
import { KNOX_DROP_MAX } from "@/lib/knox-scan-progress";
import { shopUsersFor } from "@/lib/job-guard";
import { KNOX_DROP_FEATURE } from "@/lib/module-files";
import { recordFileDelete } from "@/lib/file-delete-audit";
import { volumeById, volumeDropTarget } from "@/lib/module-volume";
import { assertSameShop, fileDeleteHeaders } from "@/lib/module-volume-core";
import {
  assertOwnKnoxDrop,
  knoxHostReadError,
  knoxListFilter,
  requireReadableKnoxDrop,
  sweepExpiredKnoxRows,
  upsertKnoxDrop,
  type KnoxScope,
} from "@/lib/knox-shop";

const HOST = () => (process.env.FILES_HOST_URL || "https://files.crok.us.com").replace(/\/$/, "");
const TOKEN = () => (process.env.FILES_HOST_TOKEN || "").trim();
const DAYS = [1, 3, 7, 14, 30] as const;
const MAX_DROP = KNOX_DROP_MAX;

export type KnoxDrop = {
  id: string;
  label: string;
  byName: string;
  mine: boolean;
  size: number;
  days: number;
  expiresAt: string;
};

let ready = false;

async function ensure() {
  if (ready) return;
  const sql = await getSql();
  await requireTables((text, params) => sql.query(text, params), ["knox_drops"], "Knox drops");
  ready = true;
}

function cleanId(id: string) {
  if (!/^[a-zA-Z0-9]{8,40}$/.test(id)) throw new Error("Bad drop id");
  return id;
}

function descriptionOf(raw: string) {
  const text = raw.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (text.length < 3) throw new Error("Add a description.");
  if (/[\\/]/.test(text) || /\.[a-z0-9]{1,5}$/i.test(text)) {
    throw new Error("Describe it. Do not name the file.");
  }
  return text;
}

function hostReady() {
  if (!TOKEN()) throw new Error("Files host token is not set on the desk.");
}

function hostHeaders(extra?: Record<string, string>) {
  const token = TOKEN();
  return {
    authorization: `Bearer ${token}`,
    "x-drop-token": token,
    ...cfAccessHeaders(),
    ...extra,
  };
}

async function putChunk(id: string, bytes: Buffer, offset: number, expires: number, extra?: Record<string, string>) {
  hostReady();
  const res = await fetch(`${HOST()}/drop/${id}`, {
    method: "PUT",
    headers: hostHeaders({
      "x-drop-offset": String(offset),
      "x-retention": "retain",
      "x-expires": String(expires),
      "content-type": "application/octet-stream",
      ...extra,
    }),
    body: new Uint8Array(bytes),
  });
  if (!res.ok) throw new Error(`Knox refused the drop (${res.status}).`);
}

/** True when the host object is gone (including already deleted). False leaves the row for a retry. */
async function deleteHostObject(
  id: string,
  volumeId: number | null,
  shopId: string | null,
  audit: { actor: string; reason: string },
): Promise<boolean> {
  if (!TOKEN()) return false;
  let extra: Record<string, string> = { ...fileDeleteHeaders(audit.actor, audit.reason) };
  if (volumeId && shopId?.trim()) {
    try {
      const sql = await getSql();
      const binding = await volumeById(sql, Number(volumeId), "storage");
      extra = {
        ...extra,
        "x-volume-dataset": binding.dataset,
        "x-shop-id": shopId.trim(),
      };
      await recordFileDelete(sql, { shopId: shopId.trim(), actor: audit.actor, reason: audit.reason, key: id });
    } catch {
      extra = { ...fileDeleteHeaders(audit.actor, audit.reason) };
    }
  }
  try {
    const res = await fetch(`${HOST()}/drop/${id}`, { method: "DELETE", headers: hostHeaders(extra) });
    return res.ok || res.status === 404 || res.status === 410;
  } catch {
    return false;
  }
}

export async function sweepKnoxDrops(): Promise<{ removed: string[]; kept: number }> {
  await ensure();
  const sql = await getSql();
  return sweepExpiredKnoxRows(asQuery(sql), (row) =>
    deleteHostObject(row.id, row.volume_id, row.shop_id, { actor: "knox-sweep", reason: "keep-for-expired" }),
  );
}

async function knoxScopeFor(userId: string): Promise<KnoxScope> {
  const [me, shop, uploader] = await Promise.all([
    shopAccessFor(userId),
    shopUsersFor(userId),
    isUploader(userId),
  ]);
  return { userId, users: shop.users, uploader, bypass: me.platformDeveloper === true };
}

function asQuery(sql: Awaited<ReturnType<typeof getSql>>) {
  return <T>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []);
}

async function volumeHeaders(sql: Awaited<ReturnType<typeof getSql>>, id: string, callerShop: string, bypass: boolean): Promise<Record<string, string>> {
  const meta = await sql.query<{ volume_id: number | null; shop_id: string | null }>(
    `select volume_id, shop_id from knox_drops where id = $1`,
    [id],
  );
  const row = meta[0];
  if (!row?.volume_id || !row.shop_id) return {};
  assertSameShop(row.shop_id, callerShop, bypass);
  const binding = await volumeById(sql, Number(row.volume_id), "storage");
  return { "x-volume-dataset": binding.dataset, "x-shop-id": row.shop_id };
}

export const listKnoxDrops = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    const scope = await knoxScopeFor(context.userId);
    const storage = me.access.storage;
    const ownOnly = !scope.uploader && (storage === "edit" || storage === "admin");
    if (!scope.uploader && !ownOnly) return [];
    await sweepKnoxDrops();
    const sql = await getSql();
    const rows = await sql.query<{
      id: string;
      label: string;
      size: number;
      days: number;
      expires_at: string;
      user_id: string;
      by_name: string | null;
    }>(
      `select d.id, d.label, d.size, d.days, d.expires_at, d.user_id,
              coalesce(nullif(trim(u.name), ''), split_part(u.email, '@', 1), 'Unknown') as by_name
       from knox_drops d
       left join "user" u on u.id = d.user_id
       where ${knoxListFilter()}
       order by d.expires_at`,
      [ownOnly, scope.userId, scope.bypass === true, [...scope.users]],
    );
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      byName: r.by_name || "Unknown",
      mine: r.user_id === context.userId,
      size: Number(r.size) || 0,
      days: Number(r.days) || 0,
      expiresAt: String(r.expires_at),
    })) satisfies KnoxDrop[];
  });

async function assertCanUpload(userId: string) {
  const me = await shopAccessFor(userId);
  const storage = me.access.storage;
  const allowed = (await isUploader(userId)) || storage === "edit" || storage === "admin" || me.isOwner || me.isDeveloper;
  if (!allowed) throw new Error("Storage edit is required to upload.");
}

const sha256Field = z.string().regex(/^[a-f0-9]{64}$/);
const ticketField = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Scan the original file before the browser seals it.
 * The temp copy is removed when the scan finishes. A clean file returns a ticket.
 */
export const scanKnoxPlain = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      id: z.string().min(8).max(40),
      offset: z.number().int().nonnegative(),
      total: z.number().int().positive(),
      base64: z.string().min(1),
      done: z.boolean(),
    }),
  )
  .handler(async ({ context, data }) => {
    await assertCanUpload(context.userId);
    if (data.total > MAX_DROP) throw new Error("500 MB max per drop.");
    const id = cleanId(data.id);
    const chunk = Buffer.from(data.base64, "base64");
    if (!chunk.length) throw new Error("Empty chunk");
    if (chunk.length > 1_500_000) throw new Error("Chunk is too large.");
    const { scanPlainFile, writeKnoxScanChunk } = await import("@/lib/knox-scan");
    try {
      return await writeKnoxScanChunk(
        {
          userId: context.userId,
          id,
          offset: data.offset,
          total: data.total,
          bytes: chunk,
          done: data.done,
          now: Date.now(),
        },
        (filePath, size) => scanPlainFile(filePath, size),
      );
    } catch (err) {
      if (err instanceof FileScanError && !err.message.includes("Nothing was sealed or uploaded.")) {
        throw new FileScanError(err.kind, `${err.message} Nothing was sealed or uploaded.`);
      }
      throw err;
    }
  });

export const putKnoxDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      id: z.string().min(8).max(40),
      label: z.string().min(1).max(80),
      days: z.number().int(),
      offset: z.number().int().nonnegative(),
      total: z.number().int().positive(),
      base64: z.string().min(1),
      ticket: ticketField,
      sha256: sha256Field,
    }),
  )
  .handler(async ({ context, data }) => {
    await assertCanUpload(context.userId);
    if (!DAYS.includes(data.days as (typeof DAYS)[number])) throw new Error("Pick 1, 3, 7, 14, or 30 days.");
    if (data.total > MAX_DROP) throw new Error("500 MB max per drop.");
    const id = cleanId(data.id);
    const chunk = Buffer.from(data.base64, "base64");
    if (!chunk.length) throw new Error("Empty chunk");
    if (chunk.length > 1_500_000) throw new Error("Chunk is too large.");
    if (data.offset === 0 && !isSealedMagic(chunk.subarray(0, 8).toString())) {
      throw new Error("That is not a sealed drop.");
    }
    await ensure();
    const sql = await getSql();
    await assertOwnKnoxDrop(asQuery(sql), id, context.userId);
    const shop = await shopUsersFor(context.userId);
    const target = await volumeDropTarget(sql, "storage", shop.shopId, KNOX_DROP_FEATURE);
    const volumeHeaders = { "x-volume-dataset": target.dataset, "x-shop-id": target.shopId };
    const { peekKnoxScanTicket } = await import("@/lib/knox-scan");
    try {
      descriptionOf(data.label);
      peekKnoxScanTicket({
        ticket: data.ticket,
        userId: context.userId,
        sha256: data.sha256,
        size: data.total,
        now: Date.now(),
      });
    } catch (err) {
      if (data.offset > 0) {
        await fetch(`${HOST()}/drop/${id}`, {
          method: "DELETE",
          headers: hostHeaders({ ...volumeHeaders, ...fileDeleteHeaders(context.userId, "drop-rejected") }),
        }).catch(() => undefined);
      }
      throw err;
    }
    const expires = Math.floor(Date.now() / 1000) + data.days * 24 * 3600;
    await putChunk(id, chunk, data.offset, expires, volumeHeaders);
    return { ok: true as const };
  });

/**
 * Record a sealed drop only when this person still holds an unused scan ticket
 * for that plaintext size and hash. Otherwise delete the object and write no row.
 */
export const finishKnoxDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      id: z.string().min(8).max(40),
      label: z.string().min(1).max(80),
      days: z.number().int(),
      total: z.number().int().positive(),
      ticket: ticketField,
      sha256: sha256Field,
    }),
  )
  .handler(async ({ context, data }) => {
    await assertCanUpload(context.userId);
    if (!DAYS.includes(data.days as (typeof DAYS)[number])) throw new Error("Pick 1, 3, 7, 14, or 30 days.");
    if (data.total > MAX_DROP) throw new Error("500 MB max per drop.");
    const id = cleanId(data.id);
    const label = descriptionOf(data.label);
    await ensure();
    const sql = await getSql();
    await assertOwnKnoxDrop(asQuery(sql), id, context.userId);
    const shop = await shopUsersFor(context.userId);
    const target = await volumeDropTarget(sql, "storage", shop.shopId, KNOX_DROP_FEATURE);
    const volumeHeaders = { "x-volume-dataset": target.dataset, "x-shop-id": target.shopId };
    const { commitScannedKnoxDrop, consumeKnoxScanTicket } = await import("@/lib/knox-scan");
    await commitScannedKnoxDrop({
      accept: () =>
        consumeKnoxScanTicket({
          ticket: data.ticket,
          userId: context.userId,
          sha256: data.sha256,
          size: data.total,
          now: Date.now(),
        }),
      removeObject: async () => {
        await fetch(`${HOST()}/drop/${id}`, {
          method: "DELETE",
          headers: hostHeaders({ ...volumeHeaders, ...fileDeleteHeaders(context.userId, "drop-rejected") }),
        }).catch(() => undefined);
      },
      record: async () => {
        await upsertKnoxDrop(asQuery(sql), {
          id,
          userId: context.userId,
          label,
          size: data.total,
          days: data.days,
          volumeId: target.volumeId,
          shopId: target.shopId,
        });
      },
    });
    await noteChange(context.userId, "file", `{who} dropped a file on knox.`);
    return { ok: true as const };
  });

export const readKnoxDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.string().min(8).max(40) }))
  .handler(async ({ context, data }) => {
    const id = cleanId(data.id);
    await ensure();
    const sql = await getSql();
    const scope = await knoxScopeFor(context.userId);
    await requireReadableKnoxDrop(asQuery(sql), scope, id);
    hostReady();
    const caller = await shopUsersFor(context.userId);
    const res = await fetch(`${HOST()}/drop/${id}`, { headers: hostHeaders(await volumeHeaders(sql, id, caller.shopId, scope.bypass === true)) });
    const readError = knoxHostReadError(res.status);
    if (readError) throw new Error(readError);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) {
      throw new Error("That drop is over 20 MB. Use the slice read.");
    }
    return { base64: buf.toString("base64") };
  });

export const readKnoxDropAt = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      id: z.string().min(8).max(40),
      offset: z.number().int().nonnegative(),
      length: z.number().int().positive().max(1_200_000),
    }),
  )
  .handler(async ({ context, data }) => {
    const id = cleanId(data.id);
    await ensure();
    const sql = await getSql();
    const scope = await knoxScopeFor(context.userId);
    await requireReadableKnoxDrop(asQuery(sql), scope, id);
    hostReady();
    const caller = await shopUsersFor(context.userId);
    const res = await fetch(`${HOST()}/drop/${id}`, {
      headers: hostHeaders({
        ...(await volumeHeaders(sql, id, caller.shopId, scope.bypass === true)),
        "x-drop-offset": String(data.offset),
        "x-drop-length": String(data.length),
      }),
    });
    const readError = knoxHostReadError(res.status);
    if (readError) throw new Error(readError);
    if (res.headers.get("x-drop-slice") !== "1") {
      throw new Error("811 is still sending the whole file. The slice update is not live yet.");
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { base64: buf.toString("base64"), size: buf.length };
  });

export const removeKnoxDrop = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.string().min(8).max(40) }))
  .handler(async ({ context, data }) => {
    const id = cleanId(data.id);
    await ensure();
    const sql = await getSql();
    const gone = await sql.query<{ id: string; volume_id: number | null; shop_id: string | null }>(
      `delete from knox_drops where id = $1 and user_id = $2 returning id, volume_id, shop_id`,
      [id, context.userId],
    );
    if (!gone[0]) throw new Error("Only the uploader can delete this drop.");
    await deleteHostObject(gone[0].id, gone[0].volume_id, gone[0].shop_id, {
      actor: context.userId,
      reason: "drop-removed",
    });
    return { ok: true as const };
  });
