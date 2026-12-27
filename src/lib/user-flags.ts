/**
 * Developer flag on People. Owner or admin, after step-up. Not Developer Test Mode.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import {
  DEVELOPER_FLAG,
  assertDeveloperToggle,
  canEditDeveloperFlag,
  commitDeveloperToggle,
  type Q,
} from "@/lib/user-flags-core";

function asQ(sql: Awaited<ReturnType<typeof getSql>>): Q {
  return (text, params) => sql.query(text, params ?? []);
}

/** Shop seat, not the platform-developer role override. An admin with the flag stays an admin. */
async function editor(userId: string): Promise<{ isOwner: boolean; role: string }> {
  const me = await shopAccessFor(userId);
  const sql = await getSql();
  const rows = await sql.query<{ role: string }>(
    `select role from employees
      where user_id = $1 and active
      order by case lower(role) when 'owner' then 0 when 'admin' then 1 else 2 end
      limit 1`,
    [userId],
  );
  const role = (rows[0]?.role ?? me.role).trim().toLowerCase();
  return { isOwner: me.isOwner || role === "owner", role };
}

export const listDeveloperFlags = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await editor(context.userId);
    const canEdit = canEditDeveloperFlag(me);
    if (!canEdit) return { canEdit: false, viewerIsOwner: false, selfUserId: context.userId, flags: [] as { userId: string; enabled: boolean }[] };
    const sql = await getSql();
    const rows = await sql.query<{ user_id: string; enabled: boolean | string }>(
      `select user_id, enabled from user_flags where flag = $1`,
      [DEVELOPER_FLAG],
    );
    return {
      canEdit: true,
      viewerIsOwner: me.isOwner,
      selfUserId: context.userId,
      flags: rows.map((row) => ({
        userId: row.user_id,
        enabled: row.enabled === true || row.enabled === "t" || row.enabled === "true",
      })),
    };
  });

export const setDeveloperFlag = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z.object({
      userId: z.string().min(1).max(80),
      enabled: z.boolean(),
      grantId: z.string().max(80).optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const me = await editor(context.userId);
    const input = {
      actorId: context.userId,
      actorIsOwner: me.isOwner,
      actorRole: me.role,
      targetUserId: data.userId,
      enabled: data.enabled,
      sessionId: context.sessionId,
    };
    const sql = await getSql();
    await assertDeveloperToggle(asQ(sql), input);
    const result = await inShopTransaction((q) =>
      commitDeveloperToggle(q, { ...input, grantId: data.grantId ?? "", env: process.env }),
    );
    if (result.changed) await noteChange(context.userId, "people", result.sentence);
    return { enabled: result.enabled, changed: result.changed, proof: result.proof };
  });
