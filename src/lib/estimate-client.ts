import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { crmRights, CrmError, saveAccount, type Query } from "@/lib/crm-core";
import { jobEditMiddleware } from "@/lib/job-scope";

/**
 * CRM accounts for the estimate's shop. Creating a client uses the same
 * CRM edit right as the CRM screen. Listing is shop-scoped for anyone who
 * can edit the estimate; another shop's rows are not returned.
 */

export type EstimateClient = { id: string; name: string };

export type EstimateClients = {
  clients: EstimateClient[];
  canCreate: boolean;
};

async function shopQuery(userId: string) {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const q: Query = (text, params) => sql.query(text, params);
  const rights = crmRights({ level: me.access.crm ?? "none", isOwner: me.isOwner, isDeveloper: me.isDeveloper });
  return { me, shopId, q, rights, name: "" };
}

export const listEstimateClients = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<EstimateClients> => {
    const { shopId, q, rights } = await shopQuery(context.userId);
    let clients: EstimateClient[] = [];
    try {
      const rows = await q<{ id: string; name: string }>(
        `select id::text as id, name from crm_accounts where shop_id = $1 order by lower(name) limit 2000`,
        [shopId],
      );
      clients = rows.map((row) => ({ id: row.id, name: row.name }));
    } catch {
      clients = [];
    }
    return { clients, canCreate: rights.canEdit };
  });

export const createEstimateClient = createServerFn({ method: "POST" })
  .middleware([jobEditMiddleware])
  .validator(z.object({ name: z.string().min(1).max(200) }))
  .handler(async ({ context, data }): Promise<EstimateClient> => {
    const { shopId, q, rights } = await shopQuery(context.actorUserId);
    if (!rights.canEdit) throw new Error("You can view CRM but not change it. Ask an owner for CRM edit access.");
    const who = await q<{ name: string | null; email: string | null }>(
      `select name, email from "user" where id = $1 limit 1`,
      [context.actorUserId],
    ).catch(() => [] as { name: string | null; email: string | null }[]);
    const name = (who[0]?.name || who[0]?.email?.split("@")[0] || "Someone").trim();
    try {
      const account = await saveAccount(q, { userId: context.actorUserId, shopId, name, canEdit: true, isAdmin: rights.isAdmin }, {
        name: data.name,
        kind: "customer",
      });
      return { id: account.id, name: account.name };
    } catch (err) {
      if (err instanceof CrmError) throw new Error(err.message);
      throw err;
    }
  });
