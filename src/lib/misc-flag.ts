/**
 * Server gate for the miscellaneous flag. The rank rule lives in misc-flag-core.
 */
import { createServerFn } from "@tanstack/react-start";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import {
  canEditMiscFlag,
  insertMiscFlagAudit,
  refuseMiscFlagEdit,
  type MiscFlagActor,
} from "./misc-flag-core.ts";

export {
  DEFAULT_MISC_PCT,
  MISC_FLAG_RANK_DENIED,
  canEditMiscFlag,
  insertMiscFlagAudit,
  lineMiscFromCatalog,
  miscFlagActor,
  miscFlagRank,
  refuseMiscFlagEdit,
} from "./misc-flag-core.ts";
export type { LineMiscDecision, MiscChild, MiscFlagActor } from "./misc-flag-core.ts";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export async function readMiscFlagActor(userId: string, shopId: string): Promise<MiscFlagActor> {
  const me = await shopAccessFor(userId);
  const sql = await getSql();
  try {
    const rows = await sql.query<{ label: string | null; rank: number | null }>(
      `select label, rank from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, me.role],
    );
    const row = rows[0];
    if (row) {
      return {
        slug: me.role,
        label: row.label || me.role,
        rank: row.rank == null ? null : Number(row.rank),
        stored: true,
      };
    }
  } catch {
    /* shop_roles.rank arrives with migration 0204 */
  }
  return { slug: me.role, label: me.role, rank: null, stored: false };
}

export async function assertCanEditMiscFlag(userId: string): Promise<void> {
  const shopId = await shopIdFor(userId);
  const actor = await readMiscFlagActor(userId, shopId);
  refuseMiscFlagEdit(actor);
}

export async function writeMiscFlagAudit(
  query: Query,
  input: {
    shopId: string;
    actorId: string;
    target: "part" | "line";
    targetId: number;
    oldValue: boolean | null;
    newValue: boolean;
  },
): Promise<void> {
  if (input.oldValue === input.newValue) return;
  await insertMiscFlagAudit(query, input);
  const which = input.target === "part" ? "a catalog part" : "an estimate line";
  const from = input.oldValue == null ? "unset" : input.oldValue ? "on" : "off";
  const to = input.newValue ? "on" : "off";
  await noteChange(input.actorId, "estimate", `{who} set MISC ${to} on ${which} (was ${from}).`);
}

export const miscFlagAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const shopId = await shopIdFor(context.userId);
    const actor = await readMiscFlagActor(context.userId, shopId);
    return { canEdit: canEditMiscFlag(actor) };
  });
