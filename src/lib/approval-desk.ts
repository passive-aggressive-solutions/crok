import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import {
  ApprovalSettingsError,
  approvalSettings,
  canEditApprovalSettings,
  type Query,
  type SettingsActor,
} from "@/lib/approvals-settings";
import {
  cleanLevels,
  loadApprovalLevels,
  saveApprovalLevels,
  type ApprovalLevel,
  type LevelKind,
} from "@/lib/approval-levels";
import { signoffSettings } from "@/lib/estimate-signoff";
import type { Band } from "@/lib/estimate-signoff-core";

/**
 * Approvals settings. Owner and admin only, for their own shop.
 * Timesheet approvers, expense amount levels, purchase (Project Manager) rules,
 * and the estimate sign-off levels already stored for the shop.
 */

const BUILTIN: { slug: string; label: string }[] = [
  { slug: "admin", label: "Admin" },
  { slug: "owner", label: "Owner" },
  { slug: "project_manager", label: "Project Manager" },
  { slug: "chief_estimator", label: "Chief estimator" },
  { slug: "estimator", label: "Estimator" },
  { slug: "accounting", label: "Accounting" },
  { slug: "foreman", label: "Foreman" },
];

export type ApprovalDesk = {
  canEdit: boolean;
  writesCompanyDefault: boolean;
  enabled: boolean;
  timesheets: boolean;
  receipts: boolean;
  estimatesOn: boolean;
  bands: Band[];
  timesheetLevels: ApprovalLevel[];
  receiptLevels: ApprovalLevel[];
  purchaseLevels: ApprovalLevel[];
  roles: { slug: string; label: string }[];
};

async function actorFor(userId: string): Promise<{ q: Query; actor: SettingsActor; shopId: string }> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const q: Query = (text, params) => sql.query(text, params);
  return {
    q,
    shopId,
    actor: {
      userId,
      shopId,
      role: me.role,
      isOwner: me.isOwner,
      isDeveloper: me.isDeveloper,
      platformDeveloper: me.platformDeveloper === true,
    },
  };
}

export const getApprovalDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ApprovalDesk> => {
    const { q, actor, shopId } = await actorFor(context.userId);
    const canEdit = canEditApprovalSettings(actor);
    const blank: ApprovalDesk = {
      canEdit: false,
      writesCompanyDefault: false,
      enabled: false,
      timesheets: false,
      receipts: false,
      estimatesOn: false,
      bands: [],
      timesheetLevels: [],
      receiptLevels: [],
      purchaseLevels: [],
      roles: [],
    };
    if (!canEdit) return blank;
    const settings = await approvalSettings(q, actor.platformDeveloper ? undefined : shopId);
    const levels = await loadApprovalLevels(q, actor.platformDeveloper ? "*" : shopId);
    const signoff = await signoffSettings(q, actor.platformDeveloper ? undefined : shopId);
    const roles = await q<{ slug: string; label: string }>(`select slug, label from shop_roles where shop_id = $1 order by label`, [shopId]).catch(
      () => [] as { slug: string; label: string }[],
    );
    const merged = new Map<string, string>();
    for (const role of BUILTIN) merged.set(role.slug, role.label);
    for (const role of roles) merged.set(role.slug, role.label || role.slug);
    return {
      canEdit: true,
      writesCompanyDefault: actor.platformDeveloper,
      enabled: settings.enabled,
      timesheets: settings.timesheets,
      receipts: settings.receipts,
      estimatesOn: signoff.enabled,
      bands: signoff.bands,
      timesheetLevels: levels.timesheets,
      receiptLevels: levels.receipts,
      purchaseLevels: levels.purchases,
      roles: [...merged.entries()].map(([slug, label]) => ({ slug, label })),
    };
  });

const LevelZ = z.object({
  from: z.number().min(0).max(1e12),
  roles: z.array(z.string().max(80)).max(50),
  supervisor: z.boolean(),
  pm: z.boolean(),
});

export const saveApprovalDeskLevels = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      kind: z.enum(["timesheet", "receipt", "purchase"]),
      levels: z.array(LevelZ).max(10),
      enabled: z.boolean().optional(),
      typeOn: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q, actor } = await actorFor(context.userId);
    if (!canEditApprovalSettings(actor)) throw new Error("Only an owner or admin can change approval settings.");
    const kind = data.kind as LevelKind;
    try {
      const levels = await saveApprovalLevels(q, actor, kind, data.levels, { enabled: data.enabled, typeOn: data.typeOn });
      await noteChange(context.userId, "approvals", `{who} updated ${kind} approval levels (${levels.length}).`);
      return { levels: cleanLevels(levels, kind) };
    } catch (err) {
      if (err instanceof ApprovalSettingsError) throw new Error(err.message);
      throw err;
    }
  });
