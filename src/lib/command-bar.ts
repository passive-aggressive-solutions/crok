import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { resolveEstimateScope, type EstimateLevel } from "@/lib/estimate-scope-core";
import { shopUsersFor } from "@/lib/job-guard";
import {
  commandScreens,
  recordGate,
  searchCommandRecords,
  type CommandCaller,
  type CommandHit,
} from "@/lib/command-bar-core";

const input = z.object({ q: z.string().max(80).optional() });

function callerFrom(me: Awaited<ReturnType<typeof shopAccessFor>>): CommandCaller {
  return {
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    installOps: me.installOps,
    role: me.role,
    access: me.access,
    grants: me.grants,
  };
}

/**
 * Screens and shop records for the command bar. The shop, the role, and the
 * screen grants come from the signed-in person. The query cannot name a shop.
 */
export const searchCommand = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((raw: unknown) => input.parse(raw ?? {}))
  .handler(async ({ context, data }): Promise<CommandHit[]> => {
    const text = data.q ?? "";
    const me = await shopAccessFor(context.userId);
    const caller = callerFrom(me);
    const screens = commandScreens(caller, text);
    const gate = recordGate(caller);
    if (!text.trim() || (!gate.estimates && !gate.jobs && !gate.parts)) return screens;

    const shopId = await shopIdFor(context.userId);
    let shopUsers = [shopId, context.userId];
    try {
      const listed = await shopUsersFor(context.userId);
      if (listed.users.length) shopUsers = listed.users;
    } catch {
      shopUsers = [shopId, context.userId];
    }
    const rawLevel = String(me.access?.estimate ?? "none");
    const level = (["none", "view", "edit", "admin"].includes(rawLevel) ? rawLevel : "none") as EstimateLevel;
    const estimate = resolveEstimateScope(
      { userId: context.userId, shopId, level, isOwner: me.isOwner, isDeveloper: me.isDeveloper },
      "view",
    );
    const sql = await getSql();
    const records = await searchCommandRecords((textSql, params) => sql.query(textSql, params), {
      text,
      gate,
      shopId,
      shopUsers,
      estimateDataUserId: estimate.dataUserId,
    });
    return [...screens, ...records];
  });
