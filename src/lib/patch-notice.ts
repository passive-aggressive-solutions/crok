/**
 * Owner/Admin switch for the system patch notice. The header polls
 * `/api/shell-notices` and does not use these functions.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { SqlQuery } from "@/lib/active-sessions-core";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import {
  DEFAULT_PATCH_TTL_MS,
  PATCH_NOTICE_TEXT,
  canEditPatchNotice,
  patchExpiry,
  readPatchNotice,
  writePatchNotice,
} from "@/lib/patch-notice-core";

export type PatchNoticeSetting = {
  canEdit: boolean;
  on: boolean;
  expired: boolean;
  expiresAt: string | null;
  message: string;
};

function queryOf(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }): SqlQuery {
  return (text, params) => sql.query(text, params ?? []);
}

async function load(userId: string): Promise<PatchNoticeSetting> {
  const me = await shopAccessFor(userId);
  const canEdit = canEditPatchNotice(me);
  if (!canEdit) {
    return { canEdit: false, on: false, expired: false, expiresAt: null, message: PATCH_NOTICE_TEXT };
  }
  const sql = await getSql();
  const view = await readPatchNotice(queryOf(sql), new Date());
  return {
    canEdit: true,
    on: view.on,
    expired: view.expired,
    expiresAt: view.on ? view.expiresAt : null,
    message: PATCH_NOTICE_TEXT,
  };
}

export const getPatchNoticeSetting = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<PatchNoticeSetting> => load(context.userId));

export const setPatchNotice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) => z.object({ on: z.boolean() }).parse(input))
  .handler(async ({ context, data }): Promise<PatchNoticeSetting> => {
    const me = await shopAccessFor(context.userId);
    if (!canEditPatchNotice(me)) throw new Error("Only an owner or admin can change the patch notice.");
    const sql = await getSql();
    const q = queryOf(sql);
    const now = new Date();
    await writePatchNotice(q, {
      enabled: data.on,
      expiresAt: data.on ? patchExpiry(now, DEFAULT_PATCH_TTL_MS) : null,
      actor: context.userId,
    });
    const view = await readPatchNotice(q, now);
    return {
      canEdit: true,
      on: view.on,
      expired: view.expired,
      expiresAt: view.on ? view.expiresAt : null,
      message: PATCH_NOTICE_TEXT,
    };
  });
