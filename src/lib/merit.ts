/**
 * Wiki edits of kettle answers, CROKpoints, and module badges.
 * Shop scope is forced on the tables. The AI access log is not written here.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { shopUserIds } from "@/lib/approvals-settings";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { canViewJobs, projectOnShop } from "@/lib/job-guard-core";
import {
  earned,
  notePrinted,
  readStanding,
  ready,
  revertWiki,
  revisionsFor,
  saveWiki,
  thresholds,
  type EarnedBadge,
  type ThresholdRow,
  type WikiRevision,
} from "@/lib/merit-db";
import { DEFAULT_BADGE_THRESHOLDS, thresholdError } from "@/lib/merit-core";
import { MODULE_REGISTRY } from "@/lib/modules";
import { withShopScope } from "@/lib/shop-scope";
import { isItAdminRole } from "@/lib/storage-volume-jobs-core";

export type { EarnedBadge, ThresholdRow, WikiRevision };
export { awardAcceptedEstimate, notePrinted } from "@/lib/merit-db";

const BODY = 4000;

export async function standingAnswer(shopId: string, userId: string, screenId: string, question: string): Promise<string | null> {
  const sql = await getSql();
  if (!(await ready(sql, "assistant_wiki"))) return null;
  return withShopScope(shopId, userId, (tx) => readStanding(tx, shopId, screenId, question));
}

const wikiInput = z.object({
  screenId: z.string().max(80),
  question: z.string().min(1).max(500),
  body: z.string().max(BODY),
  base: z.string().max(BODY),
});

export const listMyBadges = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ badges: EarnedBadge[]; canSetThresholds: boolean }> => {
    const me = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const mine = await withShopScope(shopId, context.userId, async (tx) => (await earned(tx, shopId)).get(context.userId) ?? []);
    return { badges: mine, canSetThresholds: isItAdminRole(me) };
  });

export const listShopMerit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ userId: string; badges: EarnedBadge[] }[]> => {
    const shopId = await shopIdFor(context.userId);
    const rows = await withShopScope(shopId, context.userId, (tx) => earned(tx, shopId));
    return [...rows.entries()].map(([userId, badges]) => ({ userId, badges }));
  });

export const listBadgeThresholds = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ canEdit: boolean; rows: ThresholdRow[] }> => {
    const me = await shopAccessFor(context.userId);
    const shopId = await shopIdFor(context.userId);
    const saved = await withShopScope(shopId, context.userId, (tx) => thresholds(tx, shopId));
    return {
      canEdit: isItAdminRole(me),
      rows: MODULE_REGISTRY.map((mod) => {
        const row = saved.get(mod.id) ?? DEFAULT_BADGE_THRESHOLDS;
        return { moduleId: mod.id, label: mod.label, bronze: row.bronze, silver: row.silver, gold: row.gold };
      }),
    };
  });

export const saveBadgeThresholds = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      rows: z
        .array(
          z.object({
            moduleId: z.string().max(40),
            bronze: z.number().int(),
            silver: z.number().int(),
            gold: z.number().int(),
          }),
        )
        .max(80),
    }),
  )
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!isItAdminRole(me)) throw new Error("Only IT Admin can change badge thresholds.");
    for (const row of data.rows) {
      if (!MODULE_REGISTRY.some((mod) => mod.id === row.moduleId)) throw new Error("That module is not in CROK.");
      const problem = thresholdError(row);
      if (problem) throw new Error(problem);
    }
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    if (!(await ready(sql, "badge_threshold"))) throw new Error("Badge thresholds turn on when this change reaches production.");
    await withShopScope(shopId, context.userId, async (tx) => {
      for (const row of data.rows) {
        const stock =
          row.bronze === DEFAULT_BADGE_THRESHOLDS.bronze &&
          row.silver === DEFAULT_BADGE_THRESHOLDS.silver &&
          row.gold === DEFAULT_BADGE_THRESHOLDS.gold;
        if (stock) {
          await tx.query(`delete from badge_threshold where shop_id = $1 and module_id = $2`, [shopId, row.moduleId]);
          continue;
        }
        await tx.query(
          `insert into badge_threshold (shop_id, module_id, bronze, silver, gold, updated_by)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (shop_id, module_id) do update
             set bronze = excluded.bronze, silver = excluded.silver, gold = excluded.gold,
                 updated_by = excluded.updated_by, updated_at = now()`,
          [shopId, row.moduleId, row.bronze, row.silver, row.gold, context.userId],
        );
      }
    });
    return { saved: true };
  });

export const listWikiRevisions = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ screenId: z.string().max(80), question: z.string().min(1).max(500) }))
  .handler(async ({ context, data }): Promise<WikiRevision[]> => {
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    if (!(await ready(sql, "assistant_wiki"))) return [];
    return withShopScope(shopId, context.userId, (tx) => revisionsFor(tx, shopId, data.screenId, data.question));
  });

export const saveWikiEdit = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(wikiInput)
  .handler(async ({ context, data }) => {
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    if (!(await ready(sql, "assistant_wiki"))) throw new Error("Wiki edits turn on when this change reaches production.");
    return withShopScope(shopId, context.userId, (tx) => saveWiki(tx, shopId, context.userId, data));
  });

export const revertWikiEdit = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ revisionId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const shopId = await shopIdFor(context.userId);
    return withShopScope(shopId, context.userId, (tx) => revertWiki(tx, shopId, context.userId, data.revisionId));
  });

export const noteProposalPrinted = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ ref: z.string().min(1).max(40) }))
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canViewJobs(me)) throw new Error("You cannot print that estimate.");
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const users = await shopUserIds((text, params) => sql.query(text, params), { shopId, userId: context.userId });
    const scope = { shopId, users, bypass: me.platformDeveloper === true };
    const rows = await sql.query<{ id: number; user_id: string }>(`select id, user_id from projects where number = $1`, [data.ref]);
    const project = rows.find((row) => projectOnShop(row.user_id, scope));
    if (!project) throw new Error("That estimate is not on this shop.");
    if (await ready(sql, "crok_point_event")) {
      await withShopScope(shopId, context.userId, (tx) => notePrinted(tx, shopId, context.userId, Number(project.id)));
    }
    return { noted: true };
  });
