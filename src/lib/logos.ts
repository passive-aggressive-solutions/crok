import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql, withTransaction } from "@/lib/db";
import { assertCanEditEstimateSetup, estimateSetupShop } from "@/lib/estimate-setup";
import { requireCleanUpload } from "@/lib/file-scan";
import {
  isRemovedLetterheadPath,
  listLetterheadLogos,
  removeLetterheadLogo,
  seedLetterheadStarters,
  setLetterheadDefault,
  type LetterheadLogoRow,
} from "@/lib/letterhead-logos-core";
import { insertLetterheadLogo, logoBytes } from "@/lib/logo-store";

export type PrintLogo = {
  id: number;
  name: string;
  src: string;
  isDefault: boolean;
  seeded: boolean;
};

/**
 * Built-in letterhead. The older clipart (Compass, Volt, Gear, Bridge,
 * Trades, Circuit, Hardhat, I-beam, Survey, Anvil) is no longer seeded.
 * BSC is seeded until the shop removes it. A removal is remembered, so the
 * next list does not put that starter back. Rows already stored stay until
 * someone removes them. The image files stay in public/logos so a row that
 * still points at one can draw.
 */
export const STARTER_LOGOS = [{ file: "bsc.jpg", name: "BSC" }] as const;

const MAX_LOGO_BYTES = 4 * 1024 * 1024;

// Uploaded letterhead bytes live in Postgres only (see logo-store.ts). Nothing here touches the disk.

/** Starter logo bytes ship in public/logos. A shop can remove any letterhead row. */
async function readPublicLogo(file: string): Promise<Buffer | null> {
  if (!/^[a-z0-9._-]+$/i.test(file) || file.includes("..")) return null;
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    return await readFile(join(process.cwd(), "public", "logos", file));
  } catch {
    return null;
  }
}

function mapLogo(r: LetterheadLogoRow, src: string): PrintLogo {
  return {
    id: r.id,
    name: r.name,
    src,
    isDefault: r.is_default,
    seeded: Boolean(r.public_path),
  };
}

/** URL the browser loads an uploaded letterhead from. Bytes are never inlined as base64. */
export function letterheadLogoUrl(id: number, version: string): string {
  return `/api/letterhead-logo?id=${id}&v=${encodeURIComponent(version)}`;
}

function srcFor(r: LetterheadLogoRow): string {
  if (r.public_path) return r.public_path;
  return letterheadLogoUrl(r.id, r.storage_key || String(r.id));
}

async function listFor(shopId: string): Promise<PrintLogo[]> {
  const sql = await getSql();
  const rows = await listLetterheadLogos(sql, shopId, STARTER_LOGOS);
  return rows.map((r) => mapLogo(r, srcFor(r)));
}

export const listLogos = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => listFor(await estimateSetupShop(context.userId)));

export const uploadLogo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    if (typeof FormData !== "undefined" && input instanceof FormData) {
      const file = input.get("file");
      if (!(file instanceof Blob)) throw new Error("Select an image");
      return { file };
    }
    throw new Error("Select an image");
  })
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const sql = await getSql();
    await seedLetterheadStarters(sql, shopId, STARTER_LOGOS);
    const file = data.file;
    const name =
      ("name" in file ? String(file.name) : "logo")
        .replace(/[/\\]/g, "")
        .slice(0, 120) || "logo";
    const contentType = file.type || "image/png";
    if (!contentType.startsWith("image/")) throw new Error("Upload an image file");
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.length > MAX_LOGO_BYTES) throw new Error("Logo is over 4 MB");
    await requireCleanUpload(buf);
    await insertLetterheadLogo(sql, {
      userId: shopId,
      name: name.replace(/\.[^.]+$/, "") || "Logo",
      contentType,
      buf,
    });
    await noteChange(context.userId, "settings", `{who} added logo ${name.replace(/\.[^.]+$/, "") || "Logo"}.`);
    return listFor(shopId);
  });

export const setDefaultLogo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const sql = await getSql();
    const name = await setLetterheadDefault(sql, shopId, data.id);
    await noteChange(context.userId, "settings", `{who} set the default logo to ${name || "a logo"}.`);
    return listFor(shopId);
  });

export const deleteLogo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const removed = await withTransaction((tx) => removeLetterheadLogo(tx, shopId, data.id, STARTER_LOGOS));
    await noteChange(context.userId, "settings", `{who} removed logo ${removed.name}.`);
    return removed.rows.map((r) => mapLogo(r, srcFor(r)));
  });

export async function loadLogoBytes(
  userId: string,
  id: number,
): Promise<{ contentType: string; buf: Buffer } | null> {
  const sql = await getSql();
  const rows = await sql<LetterheadLogoRow & { data?: unknown }>`
    select id, name, content_type, public_path, storage_key, is_default, data
    from print_logos where id = ${id} and user_id = ${userId} limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.public_path) {
    if (isRemovedLetterheadPath(row.public_path)) return null;
    const file = row.public_path.split("/").pop() || "";
    const buf = await readPublicLogo(file);
    if (!buf) return null;
    return { contentType: row.content_type || "image/jpeg", buf };
  }
  const buf = await logoBytes("logos", row);
  if (!buf) return null;
  return { contentType: row.content_type || "image/png", buf };
}
