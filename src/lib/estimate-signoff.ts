import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import {
  ApprovalSettingsError,
  approvalSettings,
  saveEstimateBandSettings,
  shopUserIds,
  type Query,
  type SettingsActor,
} from "@/lib/approvals-settings";
import {
  acceptGate,
  bandIndex,
  bandProblems,
  cleanBands,
  DEFAULT_BANDS,
  describeBand,
  money,
  SignoffError,
  signoffRule,
  signoffState,
  type Band,
  type Signer,
  type SignoffState,
} from "@/lib/estimate-signoff-core";

/**
 * Estimate sign-off server side: settings (Approvals > Estimates), the queue, decisions, the nav
 * badge count, and the per-revision state the Revisions panel and purchaseRevision use.
 */

export type SignoffSettings = { enabled: boolean; bands: Band[] };

/** Settings for a shop: the shop's approval_settings row, else the company-wide '*' row. */
export async function signoffSettings(q: Query, shopId?: string): Promise<SignoffSettings> {
  const base = await approvalSettings(q, shopId);
  let rows: { shop_id: string; estimates: boolean; estimate_bands: unknown }[] = [];
  try {
    rows = await q(`select shop_id, estimates, estimate_bands from approval_settings where shop_id = any($1::text[])`, [["*", ...(shopId ? [shopId] : [])]]);
  } catch {
    rows = []; // 0078 not applied yet: no gate
    return { enabled: false, bands: cleanBands(DEFAULT_BANDS) };
  }
  const row = (shopId ? rows.find((r) => r.shop_id === shopId) : undefined) ?? rows.find((r) => r.shop_id === "*");
  const bandsRaw = typeof row?.estimate_bands === "string" ? JSON.parse(row.estimate_bands) : row?.estimate_bands;
  return { enabled: base.enabled && (row ? Boolean(row.estimates) : true), bands: row ? cleanBands(bandsRaw) : cleanBands(DEFAULT_BANDS) };
}

export async function signerFor(q: Query, actorUserId: string): Promise<{ signer: Signer; shopId: string; isAdmin: boolean; isDeveloper: boolean; platformDeveloper: boolean }> {
  const [me, shopId] = await Promise.all([shopAccessFor(actorUserId), shopIdFor(actorUserId)]);
  const { employeeIsManager } = await import("@/lib/approval-actor");
  const label = (await q<{ label: string }>(`select label from shop_roles where shop_id = $1 and slug = $2 limit 1`, [shopId, me.role]).catch(() => []))[0]?.label ?? "";
  const r = me.role.trim().toLowerCase();
  return {
    signer: { userId: actorUserId, role: me.role, roleLabel: label, isOwner: me.isOwner, isManager: await employeeIsManager(q, shopId, actorUserId) },
    shopId,
    isAdmin: me.isOwner || me.isDeveloper || r === "owner" || r === "admin",
    isDeveloper: me.isDeveloper,
    platformDeveloper: me.platformDeveloper === true,
  };
}

export type RevisionSignoff = {
  state: SignoffState;
  bandFrom: number | null;
  needs: string;
  decidedBy: string;
  decidedAt: string;
  reason: string;
  canSignOff: boolean;
  why: string;
  acceptBlocked: string;
};

type RevRow = {
  id: number;
  rev: number;
  baseline: number;
  published_by: string | null;
  created_by: string | null;
  decision: string | null;
  decided_by: string | null;
  decided_at: string | null;
  reason: string | null;
};

async function names(q: Query, ids: string[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await q<{ id: string; name: string | null }>(`select id, name from "user" where id = any($1::text[])`, [list]).catch(() => []);
  return new Map(rows.map((r) => [r.id, r.name || ""]));
}

function describe(s: SignoffSettings, r: RevRow, signer: Signer | null, who: Map<string, string>): RevisionSignoff {
  const idx = s.enabled ? bandIndex(s.bands, Number(r.baseline)) : -1;
  const state = s.enabled ? signoffState(idx, r.decision) : r.decision === "approved" || r.decision === "rejected" ? signoffState(0, r.decision) : "none";
  const rule = signer && state === "pending" ? signoffRule(s.bands, idx, signer, [r.created_by, r.published_by]) : { ok: false, reason: "" };
  return {
    state,
    bandFrom: idx >= 0 ? s.bands[idx].from : null,
    needs: idx >= 0 ? describeBand(s.bands[idx], who) : "",
    decidedBy: r.decided_by ? who.get(r.decided_by) || "" : "",
    decidedAt: r.decided_at ? String(r.decided_at) : "",
    reason: r.reason ?? "",
    canSignOff: rule.ok,
    why: rule.reason,
    acceptBlocked: acceptGate(s.enabled, s.bands, Number(r.baseline), r.decision).reason,
  };
}

const REV_SELECT = `select r.id, r.rev, r.baseline, r.published_by, p.created_by,
         s.status as decision, s.decided_by, s.decided_at, s.reason
    from estimate_revisions r
    join projects p on p.id = r.project_id
    left join estimate_signoffs s on s.revision_id = r.id`;

/** Sign-off state of every revision of one estimate, for the Revisions panel. */
export async function revisionSignoffs(q: Query, projectId: number, actorUserId: string): Promise<Map<number, RevisionSignoff>> {
  const { signer, shopId } = await signerFor(q, actorUserId);
  const s = await signoffSettings(q, shopId);
  let rows: RevRow[] = [];
  try {
    rows = await q<RevRow>(`${REV_SELECT} where r.project_id = $1`, [projectId]);
  } catch {
    return new Map(); // 0078 not applied yet
  }
  const who = await names(q, [...rows.map((r) => r.decided_by ?? ""), ...s.bands.flatMap((b) => b.people)]);
  return new Map(rows.map((r) => [Number(r.id), describe(s, r, signer, who)]));
}

/**
 * The accept gate inside purchaseRevision's transaction (after the estimate row is locked).
 * Throws when the revision still needs a sign-off or was rejected.
 */
/** Accept gate. Contract review owns the decision. A legacy approved or rejected sign-off is still read. */
export async function assertAcceptable(tx: Query, shopId: string, revisionId: number): Promise<void> {
  const { assertContractReview } = await import("@/lib/contract-review-store");
  await assertContractReview(tx, shopId, revisionId);
}

// ---------------------------------------------------------------- queue

async function ctx(actorUserId: string) {
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params);
  const me = await signerFor(q, actorUserId);
  const settings = await signoffSettings(q, me.shopId);
  const users = await shopUserIds(q, { shopId: me.shopId, userId: actorUserId });
  return { q, ...me, settings, users };
}

/** Nav badge: contract reviews that still block accept. */
export const getEstimateSignoffCount = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ estimates: number }> => {
    const { contractReviewQueue } = await import("@/lib/contract-review-store");
    const { shopIdFor } = await import("@/lib/access");
    const sql = await getSql();
    const q: Query = (text, params) => sql.query(text, params);
    const shopId = await shopIdFor(context.userId);
    const users = await shopUserIds(q, { shopId, userId: context.userId });
    const items = await contractReviewQueue(q, shopId, users, context.userId).catch(() => []);
    return { estimates: items.length };
  });

// ---------------------------------------------------------------- settings (Owner/Admin)

export type SignoffSettingsView = SignoffSettings & {
  canEdit: boolean;
  /** Platform developer edits the company default. Everyone else edits their shop. */
  writesCompanyDefault: boolean;
  roles: { slug: string; label: string }[];
  people: { userId: string; name: string }[];
};

export const getEstimateSignoffSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<SignoffSettingsView> => {
    const c = await ctx(context.userId);
    const settings = c.platformDeveloper ? await signoffSettings(c.q) : c.settings;
    const roles = await c.q<{ slug: string; label: string }>(`select slug, label from shop_roles where shop_id = $1 order by label`, [c.shopId]).catch(() => []);
    const people = await c.q<{ user_id: string; name: string }>(
      `select user_id, name from employees where shop_id = $1 and active and coalesce(user_id, '') <> '' order by name`,
      [c.shopId],
    ).catch(() => []);
    return {
      ...settings,
      canEdit: c.isAdmin,
      writesCompanyDefault: c.platformDeveloper,
      roles: c.isAdmin ? roles : [],
      people: c.isAdmin ? people.map((p) => ({ userId: p.user_id, name: p.name })) : [],
    };
  });

const BandZ = z.object({ from: z.number().positive().max(1e12), roles: z.array(z.string().max(80)).max(50), people: z.array(z.string().max(200)).max(50) });

export const saveEstimateSignoffSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ enabled: z.boolean(), bands: z.array(BandZ).max(10) }).parse(input))
  .handler(async ({ context, data }) => {
    const c = await ctx(context.userId);
    if (!c.isAdmin) throw new Error("Only an owner or admin can change estimate sign-off.");
    const bands = cleanBands(data.bands);
    const problems = bandProblems(bands);
    if (problems.length) throw new Error(problems.join(" "));
    const actor: SettingsActor = {
      userId: context.userId,
      shopId: c.shopId,
      role: c.signer.role,
      isOwner: c.signer.isOwner,
      isDeveloper: c.isDeveloper,
      platformDeveloper: c.platformDeveloper,
    };
    try {
      await saveEstimateBandSettings(c.q, actor, { enabled: data.enabled, bands });
    } catch (err) {
      if (err instanceof ApprovalSettingsError) throw new Error(err.message);
      throw err;
    }
    await noteChange(
      context.userId,
      "approvals",
      `{who} ${data.enabled ? "set" : "turned off"} estimate sign-off${data.enabled ? `: ${bands.map((b) => `from ${money(b.from)} ${describeBand(b)}`).join("; ") || "no bands"}` : ""}.`,
    );
    return { ...(c.platformDeveloper ? await signoffSettings(c.q) : await signoffSettings(c.q, c.shopId)), writesCompanyDefault: c.platformDeveloper };
  });
