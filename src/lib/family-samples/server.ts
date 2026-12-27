/**
 * Family sample companies: state, load, remove. Software owner only.
 * Everyone else gets canManage false and the control stays hidden.
 * Load and remove spend a major step-up grant (passkey first, no SMS) and
 * write a line to the change log.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopSwitchFacts } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { inShopTransaction } from "@/lib/shop-tx";
import { familySampleState, type FamilySampleState, type Q } from "@/lib/family-samples/core";
import { loadFamilySamplesGated, removeFamilySamplesGated } from "@/lib/family-samples/gate";

async function actorFor(userId: string): Promise<{ userId: string; softwareOwner: boolean }> {
  const facts = await shopSwitchFacts(userId);
  return { userId, softwareOwner: facts.softwareOwner };
}

async function stateFor(actor: { softwareOwner: boolean }): Promise<FamilySampleState> {
  const sql = await getSql();
  const q: Q = (text, params) => sql.query(text, params ?? []);
  return familySampleState(q, actor);
}

export const getFamilySamples = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<FamilySampleState> => stateFor(await actorFor(context.userId)));

export const loadFamilySampleShops = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ grantId: z.string().max(80).optional() }))
  .handler(async ({ context, data }): Promise<FamilySampleState> => {
    const actor = await actorFor(context.userId);
    const done = await inShopTransaction((q) => loadFamilySamplesGated(q, actor, data.grantId ?? "", process.env));
    const loaded = done.loaded.length ? done.loaded.join(", ") : "none";
    const skipped = done.skipped.length ? done.skipped.join(", ") : "none";
    await noteChange(context.userId, "company", "{who} loaded the Family sample companies. New: " + loaded + ". Already there: " + skipped + ".");
    console.info("[family-samples] load", JSON.stringify({ user: context.userId, loaded: done.loaded, skipped: done.skipped }));
    return stateFor(actor);
  });

export const removeFamilySampleShops = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ grantId: z.string().max(80).optional(), confirm: z.string().max(10) }))
  .handler(async ({ context, data }): Promise<FamilySampleState> => {
    const actor = await actorFor(context.userId);
    const done = await inShopTransaction((q) => removeFamilySamplesGated(q, actor, data.grantId ?? "", process.env, data.confirm));
    const removed = done.removed.length ? done.removed.join(", ") : "none";
    await noteChange(context.userId, "company", "{who} removed the Family sample companies (" + removed + ", " + done.rows + " rows). Shops 10000 and 10001 were checked unchanged.");
    console.info("[family-samples] remove", JSON.stringify({ user: context.userId, removed: done.removed, rows: done.rows }));
    return stateFor(actor);
  });
