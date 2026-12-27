import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { requireTables } from "@/lib/schema-ready";
import { resolveEstimateScope, type EstimateLevel } from "@/lib/estimate-scope-core";
import {
  ACCOUNT_KINDS,
  ACTIVITY_KINDS,
  CrmError,
  STAGES,
  addActivity,
  clearDemo,
  crmRights,
  deleteAccount,
  deleteActivity,
  deleteContact,
  deleteOpportunity,
  getDashboard,
  getOpportunity,
  hasDemo,
  linkJob,
  listAssignees,
  listContacts,
  placeCard,
  reorderContacts,
  reorderTasks,
  getClientWork,
  type ClientWork,
  listAccounts,
  listActivities,
  listFollowUps,
  listOpportunities,
  moveStage,
  saveAccount,
  saveContact,
  saveOpportunity,
  seedDemo,
  setTaskDone,
  type Account,
  type Activity,
  type Contact,
  type CrmViewer,
  type Dashboard,
  type FollowUps,
  type Opportunity,
  type Query,
} from "@/lib/crm-core";

/**
 * CRM server functions. Every call is signed in (authMiddleware), resolves the
 * caller's shop and CRM grant (view / edit / admin) on the server, and hands
 * them to crm-core, which filters every statement by shop_id.
 */

const g = globalThis as typeof globalThis & { __crmSchema__?: Promise<void> };

/** CRM tables come from migrations. A request only checks that the catalog has them. */
function ensureSchema(sql: Awaited<ReturnType<typeof getSql>>): Promise<void> {
  g.__crmSchema__ ??= requireTables(
    (text, params) => sql.query(text, params),
    ["crm_accounts", "crm_contacts", "crm_opportunities", "crm_activities"],
    "CRM",
  ).catch((err) => {
    g.__crmSchema__ = undefined;
    throw err;
  });
  return g.__crmSchema__;
}

async function viewerFor(userId: string): Promise<{ viewer: CrmViewer; q: Query }> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const rights = crmRights({ level: me.access.crm ?? "none", isOwner: me.isOwner, isDeveloper: me.isDeveloper });
  if (!rights.canView) throw new Error("CRM is not turned on for your account. Ask an owner for CRM access.");
  await ensureSchema(sql);
  const who = await sql.query<{ name: string | null; email: string | null }>(`select name, email from "user" where id = $1 limit 1`, [userId]);
  const name = (who[0]?.name || who[0]?.email?.split("@")[0] || "Someone").trim();
  const q: Query = (text, params) => sql.query(text, params);
  return { viewer: { userId, shopId, name, canEdit: rights.canEdit, isAdmin: rights.isAdmin }, q };
}

function friendly(err: unknown): never {
  if (err instanceof CrmError) throw new Error(err.message);
  throw err;
}

const Id = z.string().uuid();
const Text = z.string().max(5000).optional();

export type CrmBoard = {
  accounts: Account[];
  opportunities: Opportunity[];
  me: { userId: string; name: string; canEdit: boolean; isAdmin: boolean; hasDemo: boolean };
};

export const getCrmBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CrmBoard> => {
    const { viewer: v, q } = await viewerFor(context.userId);
    const [accounts, opportunities, demo] = await Promise.all([listAccounts(q, v), listOpportunities(q, v), hasDemo(q, v)]);
    return { accounts, opportunities, me: { userId: v.userId, name: v.name, canEdit: v.canEdit, isAdmin: v.isAdmin, hasDemo: demo } };
  });

export type AccountDetail = { account: Account; contacts: Contact[]; opportunities: Opportunity[]; activities: Activity[] };

export const getCrmAccount = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }): Promise<AccountDetail> => {
    const { viewer: v, q } = await viewerFor(context.userId);
    const account = (await listAccounts(q, v)).find((a) => a.id === data.id);
    if (!account) throw new Error("Account not found.");
    return {
      account,
      contacts: await listContacts(q, v, data.id),
      opportunities: await listOpportunities(q, v, { accountId: data.id }),
      activities: await listActivities(q, v, { accountId: data.id }),
    };
  });

export type OpportunityDetail = { opportunity: Opportunity; contacts: Contact[]; activities: Activity[] };

export const getCrmOpportunity = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }): Promise<OpportunityDetail> => {
    const { viewer: v, q } = await viewerFor(context.userId);
    const opportunity = await getOpportunity(q, v, data.id).catch(friendly);
    return {
      opportunity,
      contacts: await listContacts(q, v, opportunity.accountId),
      activities: await listActivities(q, v, { opportunityId: data.id }),
    };
  });

export const getCrmFollowUps = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<FollowUps> => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return listFollowUps(q, v);
  });

export const getCrmDashboard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Dashboard> => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return getDashboard(q, v);
  });

export const saveCrmAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: Id.optional(),
      name: z.string().max(400),
      kind: z.enum(ACCOUNT_KINDS).optional(),
      industry: Text,
      phone: Text,
      website: Text,
      address: Text,
      notes: Text,
      clientRef: Text,
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return saveAccount(q, v, data).catch(friendly);
  });

export const deleteCrmAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    await deleteAccount(q, v, data.id).catch(friendly);
    return { ok: true };
  });

export const saveCrmContact = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id.optional(), accountId: Id, name: z.string().max(400), title: Text, role: Text, email: Text, phone: Text, mobile: Text, notes: Text }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return saveContact(q, v, data).catch(friendly);
  });

export const deleteCrmContact = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    await deleteContact(q, v, data.id).catch(friendly);
    return { ok: true };
  });

export const saveCrmOpportunity = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: Id.optional(),
      accountId: Id,
      contactId: Id.nullable().optional(),
      name: z.string().max(400),
      amount: z.union([z.number(), z.string().max(40)]).optional(),
      probability: z.union([z.number(), z.string().max(5)]).nullable().optional(),
      closeDate: z.string().max(10).nullable().optional(),
      trade: Text,
      source: Text,
      stage: z.enum(STAGES).optional(),
      jobNumber: Text,
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return saveOpportunity(q, v, data).catch(friendly);
  });

export const moveCrmStage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, stage: z.enum(STAGES), reason: Text, note: Text }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return moveStage(q, v, data).catch(friendly);
  });

export const linkCrmJob = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, jobNumber: z.string().max(40) }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return linkJob(q, v, data).catch(friendly);
  });

export const deleteCrmOpportunity = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    await deleteOpportunity(q, v, data.id).catch(friendly);
    return { ok: true };
  });

export const addCrmActivity = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      accountId: Id.optional(),
      opportunityId: Id.nullable().optional(),
      contactId: Id.nullable().optional(),
      kind: z.enum(ACTIVITY_KINDS),
      body: z.string().max(8000),
      dueAt: z.string().max(40).optional(),
      assigneeUserId: z.string().max(200).nullable().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return addActivity(q, v, data).catch(friendly);
  });

export const setCrmTaskDone = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, done: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    await setTaskDone(q, v, data).catch(friendly);
    return { ok: true };
  });

export const deleteCrmActivity = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    await deleteActivity(q, v, data.id).catch(friendly);
    return { ok: true };
  });

/** Admin only: load the labeled sample book ("[Demo] …") so the BD team has something to try. */
export const loadCrmDemo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return seedDemo(q, v).catch(friendly);
  });

/** Admin only: remove every demo account and everything under it. Real records are untouched. */
export const clearCrmDemo = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return clearDemo(q, v).catch(friendly);
  });

/**
 * The estimate rows this caller may read (same rule as the Estimate screens): owners,
 * developers and people with estimate access see the shop's; others only their own.
 */
async function estimateOwnerFor(userId: string): Promise<string> {
  const [me, shopId] = await Promise.all([shopAccessFor(userId), shopIdFor(userId)]);
  const raw = String(me.access?.estimate ?? "none");
  const level = (["none", "view", "edit", "admin"].includes(raw) ? raw : "none") as EstimateLevel;
  return resolveEstimateScope({ userId, shopId, level, isOwner: me.isOwner, isDeveloper: me.isDeveloper }, "view").dataUserId;
}

export const getCrmClientWork = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id }))
  .handler(async ({ context, data }): Promise<ClientWork> => {
    const { viewer: v, q } = await viewerFor(context.userId);
    const dataUserId = await estimateOwnerFor(context.userId);
    return getClientWork(q, v, { accountId: data.id, dataUserId }).catch(friendly);
  });

export const placeCrmCard = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: Id, stage: z.enum(STAGES), orderedIds: z.array(Id).max(3000), reason: Text, note: Text }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return placeCard(q, v, data).catch(friendly);
  });

export const reorderCrmContacts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ accountId: Id, ids: z.array(Id).max(2000) }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return reorderContacts(q, v, data).catch(friendly);
  });

export const reorderCrmTasks = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ ids: z.array(Id).max(500) }))
  .handler(async ({ context, data }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    await reorderTasks(q, v, data.ids).catch(friendly);
    return { ok: true };
  });

export const listCrmAssignees = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { viewer: v, q } = await viewerFor(context.userId);
    return listAssignees(q, v);
  });
