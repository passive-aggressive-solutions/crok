/**
 * CRM core: accounts, contacts, opportunities on a bid pipeline, and activities
 * (notes, calls, meetings, tasks). Pure rules plus the SQL store, written
 * against a minimal query function with no app imports, so the server
 * functions (src/lib/crm.ts) and the node tests (PGLite) share one
 * implementation — the same pattern as feedback-core.
 *
 * Every store call takes the caller's CrmViewer (user, shop, rights — resolved
 * on the server from the session) and filters every statement by shop_id.
 */

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/** the owner's pipeline: lead → quoted (a proposal is out) → won / lost. */
export const STAGES = ["lead", "quoted", "won", "lost"] as const;
export type Stage = (typeof STAGES)[number];
export const OPEN_STAGES: readonly Stage[] = ["lead", "quoted"];
export const STAGE_LABEL: Record<Stage, string> = {
  lead: "Lead",
  quoted: "Quoted",
  won: "Won",
  lost: "Lost",
};
/** Default chance of award by stage; an opportunity may override it. */
export const STAGE_PROBABILITY: Record<Stage, number> = {
  lead: 20,
  quoted: 50,
  won: 100,
  lost: 0,
};

export const ACCOUNT_KINDS = ["prospect", "customer", "gc", "owner", "engineer", "partner", "other"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export const ACCOUNT_KIND_LABEL: Record<AccountKind, string> = {
  prospect: "Prospect",
  customer: "Customer",
  gc: "General contractor",
  owner: "Owner / end user",
  engineer: "Engineer / A&E",
  partner: "Partner / sub",
  other: "Other",
};

export const TRADES = ["Controls", "Electrical", "Mechanical", "Industrial", "Instrumentation", "Service", "Other"] as const;

export const ACTIVITY_KINDS = ["note", "call", "meeting", "task"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number] | "stage";
export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  note: "Note",
  call: "Call",
  meeting: "Meeting",
  task: "Task",
  stage: "Stage change",
};

export const LOSS_REASONS = [
  "Price",
  "Schedule / lead time",
  "Went with incumbent",
  "Scope or spec mismatch",
  "Project cancelled or on hold",
  "No decision",
  "Relationship",
  "Other",
] as const;
export const WIN_REASONS = [
  "Price",
  "Relationship / repeat customer",
  "Technical capability",
  "Schedule",
  "Value engineering",
  "Safety record",
  "Other",
] as const;

/**
 * Source stamped on a lead that came from the public Try a demo page
 * (src/lib/industry-demo/leads.ts). The desk shows a "Demo" tag for it. It is a
 * real lead, not sample data: it has is_demo = false, so "Remove demo data"
 * never touches it.
 */
export const DEMO_LEAD_SOURCE = "Demo";

export const NAME_MAX = 200;
export const TEXT_MAX = 2000;
export const BODY_MAX = 4000;
export const AMOUNT_MAX = 1_000_000_000;

export type CrmLevel = "none" | "view" | "edit" | "admin";

export type CrmViewer = {
  userId: string;
  shopId: string;
  name: string;
  canEdit: boolean;
  isAdmin: boolean;
};

export class CrmError extends Error {}

/** Rights from the caller's CRM grant. Owners and developers are always admins. */
export function crmRights(me: { level: string; isOwner: boolean; isDeveloper: boolean }): {
  canView: boolean;
  canEdit: boolean;
  isAdmin: boolean;
} {
  if (me.isOwner || me.isDeveloper) return { canView: true, canEdit: true, isAdmin: true };
  const level = (me.level || "none") as CrmLevel;
  return {
    canView: level === "view" || level === "edit" || level === "admin",
    canEdit: level === "edit" || level === "admin",
    isAdmin: level === "admin",
  };
}

export function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}

export function cleanText(v: unknown, max: number, field: string, optional = false): string {
  if (v == null && optional) return "";
  if (typeof v !== "string") throw new CrmError(`${field} must be text.`);
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\r\n?/g, "\n").trim();
  if (!s && !optional) throw new CrmError(`${field} is required.`);
  if (s.length > max) throw new CrmError(`${field} is too long (max ${max}).`);
  return s;
}

export function cleanAmount(v: unknown): number {
  const n = typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0) throw new CrmError("Amount must be zero or more.");
  if (n > AMOUNT_MAX) throw new CrmError("Amount is too large.");
  return Math.round(n * 100) / 100;
}

export function cleanProbability(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new CrmError("Probability must be 0–100.");
  return n;
}

export function cleanDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new CrmError("Dates must be YYYY-MM-DD.");
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw new CrmError("That date does not exist.");
  return v;
}

/** The stage's default unless the opportunity set its own; closed stages are fixed. */
export function effectiveProbability(o: { stage: Stage; probability: number | null }): number {
  if (o.stage === "won") return 100;
  if (o.stage === "lost") return 0;
  return o.probability ?? STAGE_PROBABILITY[o.stage];
}

export function weightedAmount(o: { stage: Stage; probability: number | null; amount: number }): number {
  return Math.round(o.amount * effectiveProbability(o)) / 100;
}

// ---------------------------------------------------------------- types

export type Account = {
  id: string;
  name: string;
  kind: AccountKind;
  industry: string;
  phone: string;
  website: string;
  address: string;
  notes: string;
  clientRef: string;
  isDemo: boolean;
  /** Hidden test-data flag (shown as a small TEST badge). */
  isTest: boolean;
  openCount: number;
  openValue: number;
  wonValue: number;
  contactCount: number;
  lastActivityMs: number | null;
  updatedMs: number;
};

export type Contact = {
  id: string;
  accountId: string;
  name: string;
  title: string;
  role: string;
  email: string;
  phone: string;
  mobile: string;
  notes: string;
  sortOrder: number;
  isDemo: boolean;
};

export type Opportunity = {
  id: string;
  accountId: string;
  accountName: string;
  contactId: string | null;
  contactName: string;
  name: string;
  stage: Stage;
  amount: number;
  probability: number | null;
  effectiveProbability: number;
  weighted: number;
  closeDate: string | null;
  trade: string;
  source: string;
  closeReason: string;
  closeNote: string;
  jobNumber: string;
  position: number;
  ownerUserId: string;
  ownerName: string;
  isDemo: boolean;
  nextTaskDue: number | null;
  nextTaskBody: string;
  stageChangedMs: number;
  updatedMs: number;
  createdMs: number;
};

export type Activity = {
  id: string;
  accountId: string;
  accountName: string;
  opportunityId: string | null;
  opportunityName: string;
  contactId: string | null;
  contactName: string;
  kind: ActivityKind;
  body: string;
  dueMs: number | null;
  doneMs: number | null;
  assignedUserId: string;
  assignedName: string;
  sortOrder: number;
  authorName: string;
  mine: boolean;
  isDemo: boolean;
  createdMs: number;
};

type Num = number | string | null;
const num = (v: Num): number => (v == null ? 0 : Number(v));
const numOrNull = (v: Num): number | null => (v == null ? null : Number(v));
const ms = (col: string) => `(extract(epoch from ${col}) * 1000)::float8`;

// ---------------------------------------------------------------- accounts

const ACCOUNT_SELECT = `
  select a.id, a.name, a.kind, a.industry, a.phone, a.website, a.address, a.notes, a.client_ref, a.is_demo,
    coalesce((to_jsonb(a) ->> 'is_test')::boolean, false) as is_test,
    ${ms("a.updated_at")} as updated_ms,
    (select count(*) from crm_opportunities o where o.account_id = a.id and o.stage not in ('won','lost'))::int as open_count,
    (select coalesce(sum(o.amount),0) from crm_opportunities o where o.account_id = a.id and o.stage not in ('won','lost'))::float8 as open_value,
    (select coalesce(sum(o.amount),0) from crm_opportunities o where o.account_id = a.id and o.stage = 'won')::float8 as won_value,
    (select count(*) from crm_contacts c where c.account_id = a.id)::int as contact_count,
    (select ${ms("max(x.created_at)")} from crm_activities x where x.account_id = a.id) as last_ms
  from crm_accounts a`;

type AccountRow = {
  id: string;
  name: string;
  kind: AccountKind;
  industry: string;
  phone: string;
  website: string;
  address: string;
  notes: string;
  client_ref: string;
  is_demo: boolean;
  is_test: boolean | null;
  updated_ms: Num;
  open_count: Num;
  open_value: Num;
  won_value: Num;
  contact_count: Num;
  last_ms: Num;
};

function toAccount(r: AccountRow): Account {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    industry: r.industry,
    phone: r.phone,
    website: r.website,
    address: r.address,
    notes: r.notes,
    clientRef: r.client_ref,
    isDemo: !!r.is_demo,
    isTest: !!r.is_test,
    openCount: num(r.open_count),
    openValue: num(r.open_value),
    wonValue: num(r.won_value),
    contactCount: num(r.contact_count),
    lastActivityMs: numOrNull(r.last_ms),
    updatedMs: num(r.updated_ms),
  };
}

export async function listAccounts(q: Query, v: CrmViewer): Promise<Account[]> {
  const rows = await q<AccountRow>(`${ACCOUNT_SELECT} where a.shop_id = $1 order by lower(a.name) limit 2000`, [v.shopId]);
  return rows.map(toAccount);
}

function requireEdit(v: CrmViewer) {
  if (!v.canEdit) throw new CrmError("You can view CRM but not change it. Ask an owner for CRM edit access.");
}

export type AccountInput = {
  id?: string;
  name: unknown;
  kind?: unknown;
  industry?: unknown;
  phone?: unknown;
  website?: unknown;
  address?: unknown;
  notes?: unknown;
  clientRef?: unknown;
};

export async function saveAccount(q: Query, v: CrmViewer, input: AccountInput): Promise<Account> {
  requireEdit(v);
  const kind = input.kind == null || input.kind === "" ? "prospect" : input.kind;
  if (!(ACCOUNT_KINDS as readonly unknown[]).includes(kind)) throw new CrmError("Unknown account type.");
  const vals = [
    cleanText(input.name, NAME_MAX, "Account name"),
    kind,
    cleanText(input.industry, NAME_MAX, "Industry", true),
    cleanText(input.phone, 60, "Phone", true),
    cleanText(input.website, NAME_MAX, "Website", true),
    cleanText(input.address, TEXT_MAX, "Address", true),
    cleanText(input.notes, TEXT_MAX, "Notes", true),
    cleanText(input.clientRef, NAME_MAX, "Client link", true),
  ];
  let id = input.id;
  if (id) {
    const done = await q<{ id: string }>(
      `update crm_accounts set name=$3, kind=$4, industry=$5, phone=$6, website=$7, address=$8, notes=$9, client_ref=$10, updated_at=now()
       where id = $1 and shop_id = $2 returning id`,
      [id, v.shopId, ...vals],
    );
    if (!done[0]) throw new CrmError("Account not found.");
  } else {
    const dup = await q<{ id: string }>(
      `select id from crm_accounts where shop_id = $1 and lower(name) = lower($2) limit 1`,
      [v.shopId, vals[0]],
    );
    if (dup[0]) throw new CrmError(`An account named "${vals[0]}" already exists.`);
    const made = await q<{ id: string }>(
      `insert into crm_accounts (shop_id, name, kind, industry, phone, website, address, notes, client_ref, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [v.shopId, ...vals, v.userId],
    );
    id = made[0].id;
  }
  const out = await q<AccountRow>(`${ACCOUNT_SELECT} where a.shop_id = $1 and a.id = $2`, [v.shopId, id]);
  return toAccount(out[0]);
}

export async function deleteAccount(q: Query, v: CrmViewer, id: string): Promise<void> {
  if (!v.isAdmin) throw new CrmError("Only a CRM admin can delete an account (it removes its contacts, opportunities and history).");
  const done = await q(`delete from crm_accounts where id = $1 and shop_id = $2 returning id`, [id, v.shopId]);
  if (!done[0]) throw new CrmError("Account not found.");
}

// ---------------------------------------------------------------- contacts

type ContactRow = {
  id: string;
  account_id: string;
  name: string;
  title: string;
  role: string;
  email: string;
  phone: string;
  mobile: string;
  notes: string;
  sort_order: Num;
  is_demo: boolean;
};
export const toContact = (r: ContactRow): Contact => ({
  id: r.id,
  accountId: r.account_id,
  name: r.name,
  title: r.title,
  role: r.role ?? "",
  email: r.email,
  phone: r.phone,
  mobile: r.mobile ?? "",
  notes: r.notes,
  sortOrder: num(r.sort_order),
  isDemo: !!r.is_demo,
});

/** Contacts at an account in the order the team dragged them into (then by name). */
export async function listContacts(q: Query, v: CrmViewer, accountId: string): Promise<Contact[]> {
  const rows = await q<ContactRow>(
    `select * from crm_contacts where shop_id = $1 and account_id = $2 order by sort_order, lower(name)`,
    [v.shopId, accountId],
  );
  return rows.map(toContact);
}

/**
 * Save a drag-and-drop order. ids must be exactly some contacts of this account in
 * the new order; anything else is rejected so a stale screen can't scramble data.
 */
export async function reorderContacts(q: Query, v: CrmViewer, input: { accountId: string; ids: string[] }): Promise<Contact[]> {
  requireEdit(v);
  await accountOrThrow(q, v, input.accountId);
  const have = new Set((await listContacts(q, v, input.accountId)).map((c) => c.id));
  if (new Set(input.ids).size !== input.ids.length || input.ids.some((id) => !have.has(id))) throw new CrmError("The contact list changed. Refresh and try again.");
  for (const [i, id] of input.ids.entries()) {
    await q(`update crm_contacts set sort_order = $3 where id = $1 and shop_id = $2`, [id, v.shopId, i + 1]);
  }
  return listContacts(q, v, input.accountId);
}

export type ContactInput = {
  id?: string;
  accountId: string;
  name: unknown;
  title?: unknown;
  role?: unknown;
  email?: unknown;
  phone?: unknown;
  mobile?: unknown;
  notes?: unknown;
};

export async function saveContact(q: Query, v: CrmViewer, input: ContactInput): Promise<Contact> {
  requireEdit(v);
  await accountOrThrow(q, v, input.accountId);
  const email = cleanText(input.email, NAME_MAX, "Email", true);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CrmError("That email does not look right.");
  const vals = [
    cleanText(input.name, NAME_MAX, "Contact name"),
    cleanText(input.title, NAME_MAX, "Title", true),
    email,
    cleanText(input.phone, 60, "Phone", true),
    cleanText(input.notes, TEXT_MAX, "Notes", true),
    cleanText(input.role, 60, "Role", true),
    cleanText(input.mobile, 60, "Mobile", true),
  ];
  let rows: ContactRow[];
  if (input.id) {
    rows = await q<ContactRow>(
      `update crm_contacts set name=$4, title=$5, email=$6, phone=$7, notes=$8, role=$9, mobile=$10, updated_at=now()
       where id=$1 and shop_id=$2 and account_id=$3 returning *`,
      [input.id, v.shopId, input.accountId, ...vals],
    );
    if (!rows[0]) throw new CrmError("Contact not found.");
  } else {
    rows = await q<ContactRow>(
      `insert into crm_contacts (shop_id, account_id, name, title, email, phone, notes, role, mobile, created_by, sort_order)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
         (select coalesce(max(sort_order), 0) + 1 from crm_contacts where shop_id = $1 and account_id = $2)) returning *`,
      [v.shopId, input.accountId, ...vals, v.userId],
    );
  }
  return toContact(rows[0]);
}

export async function deleteContact(q: Query, v: CrmViewer, id: string): Promise<void> {
  requireEdit(v);
  const done = await q(`delete from crm_contacts where id = $1 and shop_id = $2 returning id`, [id, v.shopId]);
  if (!done[0]) throw new CrmError("Contact not found.");
}

async function accountOrThrow(q: Query, v: CrmViewer, id: unknown): Promise<{ id: string; name: string }> {
  if (typeof id !== "string" || !id) throw new CrmError("Pick an account.");
  const rows = await q<{ id: string; name: string }>(`select id, name from crm_accounts where id = $1 and shop_id = $2`, [id, v.shopId]);
  if (!rows[0]) throw new CrmError("Account not found.");
  return rows[0];
}

// ---------------------------------------------------------------- opportunities

const OPP_SELECT = `
  select o.*, a.name as account_name, coalesce(c.name, '') as contact_name,
    to_char(o.close_date, 'YYYY-MM-DD') as close_day,
    ${ms("o.stage_changed_at")} as stage_ms, ${ms("o.updated_at")} as updated_ms, ${ms("o.created_at")} as created_ms,
    t.due_ms as next_due_ms, coalesce(t.body, '') as next_body
  from crm_opportunities o
  join crm_accounts a on a.id = o.account_id
  left join crm_contacts c on c.id = o.contact_id
  left join lateral (
    select ${ms("x.due_at")} as due_ms, x.body from crm_activities x
    where x.opportunity_id = o.id and x.kind = 'task' and x.done_at is null
    order by x.due_at nulls last limit 1
  ) t on true`;

type OppRow = {
  id: string;
  account_id: string;
  account_name: string;
  contact_id: string | null;
  contact_name: string;
  name: string;
  stage: Stage;
  amount: Num;
  probability: Num;
  close_day: string | null;
  trade: string;
  source: string;
  close_reason: string;
  close_note: string;
  job_number: string;
  position: Num;
  owner_user_id: string;
  owner_name: string;
  is_demo: boolean;
  next_due_ms: Num;
  next_body: string;
  stage_ms: Num;
  updated_ms: Num;
  created_ms: Num;
};

function toOpp(r: OppRow): Opportunity {
  const base = { stage: r.stage, probability: numOrNull(r.probability), amount: num(r.amount) };
  return {
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name,
    contactId: r.contact_id,
    contactName: r.contact_name,
    name: r.name,
    stage: r.stage,
    amount: base.amount,
    probability: base.probability,
    effectiveProbability: effectiveProbability(base),
    weighted: weightedAmount(base),
    closeDate: r.close_day,
    trade: r.trade,
    source: r.source,
    closeReason: r.close_reason,
    closeNote: r.close_note,
    jobNumber: r.job_number,
    position: num(r.position),
    ownerUserId: r.owner_user_id,
    ownerName: r.owner_name,
    isDemo: !!r.is_demo,
    nextTaskDue: numOrNull(r.next_due_ms),
    nextTaskBody: r.next_body,
    stageChangedMs: num(r.stage_ms),
    updatedMs: num(r.updated_ms),
    createdMs: num(r.created_ms),
  };
}

export async function listOpportunities(q: Query, v: CrmViewer, opts: { accountId?: string } = {}): Promise<Opportunity[]> {
  const params: unknown[] = [v.shopId];
  let where = `o.shop_id = $1`;
  if (opts.accountId) {
    params.push(opts.accountId);
    where += ` and o.account_id = $2`;
  }
  const rows = await q<OppRow>(`${OPP_SELECT} where ${where} order by o.position, o.updated_at desc limit 3000`, params);
  return rows.map(toOpp);
}

export async function getOpportunity(q: Query, v: CrmViewer, id: string): Promise<Opportunity> {
  const rows = await q<OppRow>(`${OPP_SELECT} where o.shop_id = $1 and o.id = $2`, [v.shopId, id]);
  if (!rows[0]) throw new CrmError("Opportunity not found.");
  return toOpp(rows[0]);
}

export type OpportunityInput = {
  id?: string;
  accountId: string;
  contactId?: string | null;
  name: unknown;
  amount?: unknown;
  probability?: unknown;
  closeDate?: unknown;
  trade?: unknown;
  source?: unknown;
  stage?: unknown;
  jobNumber?: unknown;
};

async function contactOk(q: Query, v: CrmViewer, accountId: string, contactId: unknown): Promise<string | null> {
  if (contactId == null || contactId === "") return null;
  const rows = await q(`select id from crm_contacts where id = $1 and shop_id = $2 and account_id = $3`, [contactId, v.shopId, accountId]);
  if (!rows[0]) throw new CrmError("That contact is not at this account.");
  return contactId as string;
}

export async function saveOpportunity(q: Query, v: CrmViewer, input: OpportunityInput): Promise<Opportunity> {
  requireEdit(v);
  await accountOrThrow(q, v, input.accountId);
  const contactId = await contactOk(q, v, input.accountId, input.contactId);
  const name = cleanText(input.name, NAME_MAX, "Opportunity name");
  const amount = cleanAmount(input.amount);
  const probability = cleanProbability(input.probability);
  const closeDate = cleanDate(input.closeDate);
  const trade = cleanText(input.trade, 60, "Trade", true);
  const source = cleanText(input.source, NAME_MAX, "Source", true);
  const jobNumber = cleanText(input.jobNumber, 40, "Job number", true);
  if (input.id) {
    const done = await q<{ id: string }>(
      `update crm_opportunities set account_id=$3, contact_id=$4, name=$5, amount=$6, probability=$7, close_date=$8,
         trade=$9, source=$10, job_number=$11, updated_at=now()
       where id=$1 and shop_id=$2 returning id`,
      [input.id, v.shopId, input.accountId, contactId, name, amount, probability, closeDate, trade, source, jobNumber],
    );
    if (!done[0]) throw new CrmError("Opportunity not found.");
    return getOpportunity(q, v, input.id);
  }
  const stage = input.stage == null ? "lead" : input.stage;
  if (!isStage(stage) || !OPEN_STAGES.includes(stage)) throw new CrmError("New opportunities start in an open stage.");
  const made = await q<{ id: string }>(
    `insert into crm_opportunities (shop_id, account_id, contact_id, name, stage, amount, probability, close_date, trade, source,
       job_number, owner_user_id, owner_name)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [v.shopId, input.accountId, contactId, name, stage, amount, probability, closeDate, trade, source, jobNumber, v.userId, v.name],
  );
  return getOpportunity(q, v, made[0].id);
}

/**
 * Move an opportunity to a stage. Closing (won/lost) needs a reason so the
 * dashboard can say why we win and lose; reopening clears it. Every move is
 * written to the timeline as a 'stage' activity.
 */
export async function moveStage(
  q: Query,
  v: CrmViewer,
  input: { id: string; stage: unknown; reason?: unknown; note?: unknown },
): Promise<Opportunity> {
  requireEdit(v);
  if (!isStage(input.stage)) throw new CrmError("Unknown stage.");
  const stage = input.stage;
  const cur = await getOpportunity(q, v, input.id);
  if (cur.stage === stage) return cur;
  let reason = "";
  let note = "";
  if (stage === "won" || stage === "lost") {
    reason = cleanText(input.reason, 100, stage === "won" ? "Win reason" : "Loss reason");
    const list: readonly string[] = stage === "won" ? WIN_REASONS : LOSS_REASONS;
    if (!list.includes(reason)) throw new CrmError(`Pick a ${stage === "won" ? "win" : "loss"} reason from the list.`);
    note = cleanText(input.note, TEXT_MAX, "Note", true);
  }
  await q(
    `update crm_opportunities set stage=$3, close_reason=$4, close_note=$5, stage_changed_at=now(), updated_at=now(),
       closed_at = case when $3 in ('won','lost') then now() else null end
     where id=$1 and shop_id=$2`,
    [input.id, v.shopId, stage, reason, note],
  );
  const body =
    `${STAGE_LABEL[cur.stage]} → ${STAGE_LABEL[stage]}` + (reason ? ` (${reason}${note ? `: ${note}` : ""})` : "");
  await q(
    `insert into crm_activities (shop_id, account_id, opportunity_id, kind, body, author_user_id, author_name)
     values ($1,$2,$3,'stage',$4,$5,$6)`,
    [v.shopId, cur.accountId, cur.id, body.slice(0, BODY_MAX), v.userId, v.name],
  );
  return getOpportunity(q, v, input.id);
}

/** Tie an opportunity to its CROK estimate (the proposal) by number. A lead with a proposal moves to Quoted. */
export async function linkJob(q: Query, v: CrmViewer, input: { id: string; jobNumber: unknown }): Promise<Opportunity> {
  requireEdit(v);
  const jobNumber = cleanText(input.jobNumber, 40, "Job number", true);
  const done = await q(`update crm_opportunities set job_number=$3, updated_at=now() where id=$1 and shop_id=$2 returning id`, [
    input.id,
    v.shopId,
    jobNumber,
  ]);
  if (!done[0]) throw new CrmError("Opportunity not found.");
  const cur = await getOpportunity(q, v, input.id);
  if (jobNumber && cur.stage === "lead") return moveStage(q, v, { id: input.id, stage: "quoted" });
  return cur;
}

/**
 * Drag and drop on the pipeline board: put a card in a column at a spot. orderedIds is
 * the target column's card ids in their new order (including the moved card). Moving to
 * won/lost still needs a reason (moveStage checks it). Positions are only rewritten for
 * cards in this shop and this stage, so a stale board can't touch anything else.
 */
export async function placeCard(
  q: Query,
  v: CrmViewer,
  input: { id: string; stage: unknown; orderedIds: string[]; reason?: unknown; note?: unknown },
): Promise<Opportunity> {
  requireEdit(v);
  if (!input.orderedIds.includes(input.id)) throw new CrmError("The board changed. Refresh and try again.");
  const moved = await moveStage(q, v, { id: input.id, stage: input.stage, reason: input.reason, note: input.note });
  for (const [i, id] of input.orderedIds.entries()) {
    await q(`update crm_opportunities set position = $4 where id = $1 and shop_id = $2 and stage = $3`, [id, v.shopId, moved.stage, i + 1]);
  }
  return getOpportunity(q, v, input.id);
}

export async function deleteOpportunity(q: Query, v: CrmViewer, id: string): Promise<void> {
  requireEdit(v);
  const rows = await q<{ owner_user_id: string }>(`select owner_user_id from crm_opportunities where id=$1 and shop_id=$2`, [id, v.shopId]);
  if (!rows[0]) throw new CrmError("Opportunity not found.");
  if (rows[0].owner_user_id !== v.userId && !v.isAdmin) throw new CrmError("Only its owner or a CRM admin can delete an opportunity.");
  await q(`delete from crm_opportunities where id=$1 and shop_id=$2`, [id, v.shopId]);
}

// ---------------------------------------------------------------- activities

const ACT_SELECT = `
  select x.id, x.account_id, a.name as account_name, x.opportunity_id, coalesce(o.name,'') as opportunity_name,
    x.contact_id, coalesce(c.name,'') as contact_name, x.kind, x.body, x.author_user_id, x.author_name, x.is_demo,
    x.assigned_user_id, x.assigned_name, x.sort_order,
    ${ms("x.due_at")} as due_ms, ${ms("x.done_at")} as done_ms, ${ms("x.created_at")} as created_ms
  from crm_activities x
  join crm_accounts a on a.id = x.account_id
  left join crm_opportunities o on o.id = x.opportunity_id
  left join crm_contacts c on c.id = x.contact_id`;

type ActRow = {
  id: string;
  account_id: string;
  account_name: string;
  opportunity_id: string | null;
  opportunity_name: string;
  contact_id: string | null;
  contact_name: string;
  kind: ActivityKind;
  body: string;
  author_user_id: string;
  author_name: string;
  assigned_user_id: string;
  assigned_name: string;
  sort_order: Num;
  is_demo: boolean;
  due_ms: Num;
  done_ms: Num;
  created_ms: Num;
};

const toAct = (v: CrmViewer) => (r: ActRow): Activity => ({
  id: r.id,
  accountId: r.account_id,
  accountName: r.account_name,
  opportunityId: r.opportunity_id,
  opportunityName: r.opportunity_name,
  contactId: r.contact_id,
  contactName: r.contact_name,
  kind: r.kind,
  body: r.body,
  dueMs: numOrNull(r.due_ms),
  doneMs: numOrNull(r.done_ms),
  assignedUserId: r.assigned_user_id ?? "",
  assignedName: r.assigned_name ?? "",
  sortOrder: num(r.sort_order),
  authorName: r.author_name,
  mine: r.author_user_id === v.userId,
  isDemo: !!r.is_demo,
  createdMs: num(r.created_ms),
});

export async function listActivities(
  q: Query,
  v: CrmViewer,
  opts: { accountId?: string; opportunityId?: string },
): Promise<Activity[]> {
  const params: unknown[] = [v.shopId];
  let where = "x.shop_id = $1";
  if (opts.opportunityId) {
    params.push(opts.opportunityId);
    where += ` and x.opportunity_id = $${params.length}`;
  } else if (opts.accountId) {
    params.push(opts.accountId);
    where += ` and x.account_id = $${params.length}`;
  }
  const rows = await q<ActRow>(`${ACT_SELECT} where ${where} order by x.created_at desc limit 500`, params);
  return rows.map(toAct(v));
}

export type ActivityInput = {
  accountId?: string;
  opportunityId?: string | null;
  contactId?: string | null;
  kind: unknown;
  body: unknown;
  /** ISO timestamp; tasks only. */
  dueAt?: unknown;
  /** Tasks only: who should do it (a CROK user id in this shop). Defaults to the author. */
  assigneeUserId?: string | null;
};

/** People in the shop a follow-up can be assigned to (signed-in CROK users only). */
export async function listAssignees(q: Query, v: CrmViewer): Promise<{ userId: string; name: string }[]> {
  const rows = await q<{ user_id: string; name: string }>(
    `select distinct on (user_id) user_id, name from employees
     where shop_id = $1 and active = true and user_id is not null and user_id <> '' order by user_id, name`,
    [v.shopId],
  );
  const out = rows.map((r) => ({ userId: r.user_id, name: r.name }));
  if (!out.some((p) => p.userId === v.userId)) out.push({ userId: v.userId, name: v.name });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function addActivity(q: Query, v: CrmViewer, input: ActivityInput): Promise<Activity> {
  requireEdit(v);
  if (!(ACTIVITY_KINDS as readonly unknown[]).includes(input.kind)) throw new CrmError("Pick note, call, meeting or task.");
  const kind = input.kind as ActivityKind;
  const body = cleanText(input.body, BODY_MAX, kind === "task" ? "Task" : "Note");
  let accountId = input.accountId;
  if (input.opportunityId) {
    const o = await getOpportunity(q, v, input.opportunityId);
    accountId = o.accountId;
  }
  await accountOrThrow(q, v, accountId);
  const contactId = await contactOk(q, v, accountId as string, input.contactId);
  let due: string | null = null;
  if (kind === "task") {
    if (typeof input.dueAt !== "string" || Number.isNaN(Date.parse(input.dueAt))) throw new CrmError("A task needs a due date.");
    due = new Date(input.dueAt).toISOString();
  }
  let assignee = { userId: "", name: "" };
  if (kind === "task") {
    assignee = { userId: v.userId, name: v.name };
    if (input.assigneeUserId && input.assigneeUserId !== v.userId) {
      const hit = (await listAssignees(q, v)).find((p) => p.userId === input.assigneeUserId);
      if (!hit) throw new CrmError("Pick someone in this shop.");
      assignee = hit;
    }
  }
  const made = await q<{ id: string }>(
    `insert into crm_activities (shop_id, account_id, opportunity_id, contact_id, kind, body, due_at, assigned_user_id, assigned_name, author_user_id, author_name)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [v.shopId, accountId, input.opportunityId || null, contactId, kind, body, due, assignee.userId, assignee.name, v.userId, v.name],
  );
  if (input.opportunityId) await q(`update crm_opportunities set updated_at = now() where id = $1 and shop_id = $2`, [input.opportunityId, v.shopId]);
  const rows = await q<ActRow>(`${ACT_SELECT} where x.shop_id = $1 and x.id = $2`, [v.shopId, made[0].id]);
  return toAct(v)(rows[0]);
}

export async function setTaskDone(q: Query, v: CrmViewer, input: { id: string; done: boolean }): Promise<void> {
  requireEdit(v);
  const done = await q(
    `update crm_activities set done_at = case when $3 then now() else null end
     where id = $1 and shop_id = $2 and kind = 'task' returning id`,
    [input.id, v.shopId, input.done],
  );
  if (!done[0]) throw new CrmError("Task not found.");
}

export async function deleteActivity(q: Query, v: CrmViewer, id: string): Promise<void> {
  requireEdit(v);
  const rows = await q<{ author_user_id: string; kind: string }>(`select author_user_id, kind from crm_activities where id=$1 and shop_id=$2`, [id, v.shopId]);
  if (!rows[0]) throw new CrmError("Not found.");
  if (rows[0].kind === "stage") throw new CrmError("Stage history stays on the record.");
  if (rows[0].author_user_id !== v.userId && !v.isAdmin) throw new CrmError("Only the author or a CRM admin can delete this.");
  await q(`delete from crm_activities where id=$1 and shop_id=$2`, [id, v.shopId]);
}

// ---------------------------------------------------------------- follow-ups + dashboard

export type FollowUps = {
  /** My open tasks, overdue first. */
  tasks: Activity[];
  /** Open opportunities I own with no open task — they need a next step. */
  noNextStep: Opportunity[];
};

export async function listFollowUps(q: Query, v: CrmViewer): Promise<FollowUps> {
  const rows = await q<ActRow>(
    `${ACT_SELECT} where x.shop_id = $1 and x.kind = 'task' and x.done_at is null and x.assigned_user_id = $2
     order by x.sort_order, x.due_at nulls last limit 500`,
    [v.shopId, v.userId],
  );
  const opps = await q<OppRow>(
    `${OPP_SELECT} where o.shop_id = $1 and o.owner_user_id = $2 and o.stage not in ('won','lost') and t.due_ms is null
     order by o.updated_at asc limit 200`,
    [v.shopId, v.userId],
  );
  return { tasks: rows.map(toAct(v)), noNextStep: opps.map(toOpp) };
}

/** Drag-and-drop order of my open follow-ups. ids must all be my open tasks. */
export async function reorderTasks(q: Query, v: CrmViewer, ids: string[]): Promise<void> {
  requireEdit(v);
  const mine = await q<{ id: string }>(
    `select id from crm_activities where shop_id = $1 and kind = 'task' and done_at is null and assigned_user_id = $2`,
    [v.shopId, v.userId],
  );
  const have = new Set(mine.map((r) => r.id));
  if (new Set(ids).size !== ids.length || ids.some((id) => !have.has(id))) throw new CrmError("Your follow-ups changed. Refresh and try again.");
  for (const [i, id] of ids.entries()) {
    await q(`update crm_activities set sort_order = $3 where id = $1 and shop_id = $2`, [id, v.shopId, i + 1]);
  }
}

// ---------------------------------------------------------------- client work (estimates, jobs, change orders)

export type ClientEstimate = { id: number; number: string; name: string; status: string; createdMs: number; linked: boolean };
export type ClientChangeOrder = { id: number; projectId: number; projectNumber: string; number: string; title: string; amount: number; status: string };
export type ClientWork = { estimates: ClientEstimate[]; jobs: ClientEstimate[]; changeOrders: ClientChangeOrder[] };

/** Same text the estimate's Client field holds, compared loosely (case and spaces). */
export function clientKey(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The client page's work list. dataUserId is the estimate owner the caller is allowed to
 * read (from the estimate scope, never from the browser). Matches estimates whose Client
 * equals the account name or its client-list name, plus any estimate an opportunity here
 * is tied to. Status 'estimate' is a proposal; anything else is a job.
 */
export async function getClientWork(
  q: Query,
  v: CrmViewer,
  input: { accountId: string; dataUserId: string },
): Promise<ClientWork> {
  const acct = await q<{ name: string; client_ref: string }>(`select name, client_ref from crm_accounts where id = $1 and shop_id = $2`, [
    input.accountId,
    v.shopId,
  ]);
  if (!acct[0]) throw new CrmError("Account not found.");
  const keys = [clientKey(acct[0].name), clientKey(acct[0].client_ref)].filter(Boolean);
  const linked = (
    await q<{ job_number: string }>(
      `select job_number from crm_opportunities where shop_id = $1 and account_id = $2 and job_number <> ''`,
      [v.shopId, input.accountId],
    )
  ).map((r) => r.job_number);
  const rows = await q<{ id: Num; number: string; name: string; status: string; created_ms: Num }>(
    `select id, number, name, status, ${ms("created_at")} as created_ms from projects
     where user_id = $1 and (lower(regexp_replace(trim(client), '\\s+', ' ', 'g')) = any($2::text[]) or number = any($3::text[]))
     order by created_at desc limit 300`,
    [input.dataUserId, keys, linked],
  );
  const all = rows.map((r) => ({
    id: num(r.id),
    number: r.number,
    name: r.name,
    status: r.status,
    createdMs: num(r.created_ms),
    linked: linked.includes(r.number),
  }));
  const ids = all.map((p) => p.id);
  const cos = ids.length
    ? await q<{ id: Num; project_id: Num; number: string; title: string; amount: Num; status: string }>(
        `select id, project_id, number, title, amount, status from change_orders where user_id = $1 and project_id = any($2::int[]) order by created_at desc`,
        [input.dataUserId, ids],
      )
    : [];
  const numberOf = new Map(all.map((p) => [p.id, p.number]));
  return {
    estimates: all.filter((p) => p.status === "estimate"),
    jobs: all.filter((p) => p.status !== "estimate"),
    changeOrders: cos.map((c) => ({
      id: num(c.id),
      projectId: num(c.project_id),
      projectNumber: numberOf.get(num(c.project_id)) ?? "",
      number: c.number,
      title: c.title,
      amount: num(c.amount),
      status: c.status,
    })),
  };
}

export type StageSummary = { stage: Stage; count: number; amount: number; weighted: number };
export type Dashboard = {
  stages: StageSummary[];
  openCount: number;
  openValue: number;
  weightedValue: number;
  wonCount: number;
  lostCount: number;
  wonValue: number;
  /** won / (won + lost), by count; null when nothing has closed. */
  winRate: number | null;
  lossReasons: { reason: string; count: number }[];
  winReasons: { reason: string; count: number }[];
  overdueTasks: number;
};

/** Pure roll-up so it can be tested without a database. */
export function summarize(opps: Pick<Opportunity, "stage" | "amount" | "probability" | "closeReason">[], overdueTasks = 0): Dashboard {
  const stages: StageSummary[] = STAGES.map((stage) => ({ stage, count: 0, amount: 0, weighted: 0 }));
  const by = new Map(stages.map((s) => [s.stage, s]));
  const loss = new Map<string, number>();
  const win = new Map<string, number>();
  for (const o of opps) {
    const s = by.get(o.stage);
    if (!s) continue;
    s.count += 1;
    s.amount += o.amount;
    s.weighted += weightedAmount(o);
    if (o.stage === "lost" && o.closeReason) loss.set(o.closeReason, (loss.get(o.closeReason) ?? 0) + 1);
    if (o.stage === "won" && o.closeReason) win.set(o.closeReason, (win.get(o.closeReason) ?? 0) + 1);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const s of stages) {
    s.amount = round(s.amount);
    s.weighted = round(s.weighted);
  }
  const open = stages.filter((s) => OPEN_STAGES.includes(s.stage));
  const won = by.get("won")!;
  const lost = by.get("lost")!;
  const sorted = (m: Map<string, number>) =>
    [...m.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  return {
    stages,
    openCount: open.reduce((n, s) => n + s.count, 0),
    openValue: round(open.reduce((n, s) => n + s.amount, 0)),
    weightedValue: round(open.reduce((n, s) => n + s.weighted, 0)),
    wonCount: won.count,
    lostCount: lost.count,
    wonValue: won.amount,
    winRate: won.count + lost.count ? Math.round((won.count / (won.count + lost.count)) * 1000) / 10 : null,
    lossReasons: sorted(loss),
    winReasons: sorted(win),
    overdueTasks,
  };
}

export async function getDashboard(q: Query, v: CrmViewer): Promise<Dashboard> {
  const opps = await listOpportunities(q, v);
  const overdue = await q<{ n: Num }>(
    `select count(*)::int as n from crm_activities where shop_id = $1 and kind = 'task' and done_at is null and due_at < now()`,
    [v.shopId],
  );
  return summarize(opps, num(overdue[0]?.n ?? 0));
}

// ---------------------------------------------------------------- demo data

/** Sample contractor book for the BD team to play with. Every row is is_demo = true. */
export const DEMO_ACCOUNTS: {
  name: string;
  kind: AccountKind;
  industry: string;
  phone: string;
  address: string;
  contacts: { name: string; title: string; email: string; phone: string }[];
  opps: {
    name: string;
    stage: Stage;
    amount: number;
    trade: string;
    source: string;
    days: number;
    reason?: string;
    activities: { kind: ActivityKind; body: string; dueDays?: number }[];
  }[];
}[] = [
  {
    name: "[Demo] Riverbend Bottling Co.",
    kind: "customer",
    industry: "Food & beverage",
    phone: "(502) 555-0141",
    address: "1200 River Rd, Louisville, KY",
    contacts: [
      { name: "Dana Whitfield", title: "Plant Engineer", email: "dana.whitfield@example.com", phone: "(502) 555-0142" },
      { name: "Marcus Hale", title: "Maintenance Manager", email: "marcus.hale@example.com", phone: "(502) 555-0143" },
    ],
    opps: [
      {
        name: "Line 3 filler PLC migration (SLC 500 → CompactLogix)",
        stage: "quoted",
        amount: 186500,
        trade: "Controls",
        source: "Repeat customer",
        days: 21,
        activities: [
          { kind: "meeting", body: "Site walk with Dana. Line 3 down 4 hrs/week on SLC faults. Wants cutover over a 3-day shutdown." },
          { kind: "task", body: "Send proposal rev B with spare-parts kit option", dueDays: 2 },
        ],
      },
      {
        name: "Boiler room MCC replacement",
        stage: "won",
        amount: 94200,
        trade: "Electrical",
        source: "Repeat customer",
        days: -30,
        reason: "Relationship / repeat customer",
        activities: [{ kind: "note", body: "PO received. Hand off to PM for scheduling." }],
      },
    ],
  },
  {
    name: "[Demo] Ohio Valley Data Center",
    kind: "owner",
    industry: "Mission critical",
    phone: "(812) 555-0110",
    address: "40 Commerce Pkwy, Jeffersonville, IN",
    contacts: [{ name: "Priya Raman", title: "Facilities Director", email: "priya.raman@example.com", phone: "(812) 555-0111" }],
    opps: [
      {
        name: "CRAH unit controls + BMS integration, Hall B",
        stage: "quoted",
        amount: 412000,
        trade: "Mechanical",
        source: "Engineer referral",
        days: 14,
        activities: [
          { kind: "call", body: "Priya asked for 5% off or a 2-week faster schedule. Checking crew availability." },
          { kind: "task", body: "Call Priya back with revised schedule", dueDays: -1 },
        ],
      },
      {
        name: "Generator paralleling switchgear study",
        stage: "lost",
        amount: 38000,
        trade: "Electrical",
        source: "Plan room",
        days: -45,
        reason: "Price",
        activities: [{ kind: "note", body: "Lost to low bidder by ~12%." }],
      },
    ],
  },
  {
    name: "[Demo] Summit Builders (GC)",
    kind: "gc",
    industry: "Commercial construction",
    phone: "(859) 555-0170",
    address: "88 Main St, Lexington, KY",
    contacts: [{ name: "Tom Brennan", title: "Senior Estimator", email: "tom.brennan@example.com", phone: "(859) 555-0171" }],
    opps: [
      {
        name: "Distribution warehouse — electrical package",
        stage: "lead",
        amount: 735000,
        trade: "Electrical",
        source: "GC invite to bid",
        days: 35,
        activities: [{ kind: "task", body: "Pull drawings from plan room and schedule takeoff", dueDays: 5 }],
      },
      {
        name: "Medical office building — fire alarm",
        stage: "lost",
        amount: 64000,
        trade: "Electrical",
        source: "GC invite to bid",
        days: -60,
        reason: "Went with incumbent",
        activities: [],
      },
    ],
  },
  {
    name: "[Demo] Bluegrass Chemical",
    kind: "prospect",
    industry: "Chemical processing",
    phone: "(270) 555-0190",
    address: "5 Industrial Dr, Calvert City, KY",
    contacts: [{ name: "Elena Ortiz", title: "Process Controls Lead", email: "elena.ortiz@example.com", phone: "(270) 555-0191" }],
    opps: [
      {
        name: "Batch reactor instrumentation upgrade",
        stage: "lead",
        amount: 120000,
        trade: "Instrumentation",
        source: "Trade show",
        days: 60,
        activities: [{ kind: "note", body: "Met Elena at the ISA expo. Interested in a Siemens S7-1500 standard." }],
      },
    ],
  },
  {
    name: "[Demo] Kentuckiana Water Authority",
    kind: "customer",
    industry: "Municipal water",
    phone: "(502) 555-0120",
    address: "300 Reservoir Ave, Louisville, KY",
    contacts: [{ name: "Gary Pruitt", title: "SCADA Supervisor", email: "gary.pruitt@example.com", phone: "(502) 555-0121" }],
    opps: [
      {
        name: "Lift station SCADA radio + RTU refresh (6 sites)",
        stage: "won",
        amount: 268000,
        trade: "Controls",
        source: "Public bid",
        days: -20,
        reason: "Technical capability",
        activities: [],
      },
      {
        name: "Treatment plant VFD replacements",
        stage: "quoted",
        amount: 152000,
        trade: "Electrical",
        source: "Public bid",
        days: 10,
        activities: [{ kind: "task", body: "Bid due — confirm bond and submit", dueDays: 0 }],
      },
    ],
  },
];

export async function hasDemo(q: Query, v: CrmViewer): Promise<boolean> {
  const rows = await q(`select 1 from crm_accounts where shop_id = $1 and is_demo = true limit 1`, [v.shopId]);
  return rows.length > 0;
}

/** Admin only. Adds the sample book once (no-op if demo rows already exist). */
export async function seedDemo(q: Query, v: CrmViewer, now = Date.now()): Promise<{ added: boolean }> {
  if (!v.isAdmin) throw new CrmError("Only a CRM admin can load demo data.");
  if (await hasDemo(q, v)) return { added: false };
  const day = 86_400_000;
  const iso = (d: number) => new Date(now + d * day).toISOString();
  for (const a of DEMO_ACCOUNTS) {
    const acc = await q<{ id: string }>(
      `insert into crm_accounts (shop_id, name, kind, industry, phone, address, notes, is_demo, created_by)
       values ($1,$2,$3,$4,$5,$6,'Demo data — safe to delete.',true,$7) returning id`,
      [v.shopId, a.name, a.kind, a.industry, a.phone, a.address, v.userId],
    );
    const accountId = acc[0].id;
    const contactIds: string[] = [];
    for (const c of a.contacts) {
      const row = await q<{ id: string }>(
        `insert into crm_contacts (shop_id, account_id, name, title, email, phone, is_demo, created_by)
         values ($1,$2,$3,$4,$5,$6,true,$7) returning id`,
        [v.shopId, accountId, c.name, c.title, c.email, c.phone, v.userId],
      );
      contactIds.push(row[0].id);
    }
    for (const o of a.opps) {
      const closed = o.stage === "won" || o.stage === "lost";
      const opp = await q<{ id: string }>(
        `insert into crm_opportunities (shop_id, account_id, contact_id, name, stage, amount, close_date, trade, source,
           close_reason, owner_user_id, owner_name, is_demo, closed_at)
         values ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,true,$13) returning id`,
        [
          v.shopId,
          accountId,
          contactIds[0] ?? null,
          o.name,
          o.stage,
          o.amount,
          iso(o.days).slice(0, 10),
          o.trade,
          o.source,
          o.reason ?? "",
          v.userId,
          v.name,
          closed ? iso(o.days) : null,
        ],
      );
      for (const x of o.activities) {
        await q(
          `insert into crm_activities (shop_id, account_id, opportunity_id, contact_id, kind, body, due_at, assigned_user_id,
             author_user_id, author_name, is_demo)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)`,
          [
            v.shopId,
            accountId,
            opp[0].id,
            contactIds[0] ?? null,
            x.kind,
            x.body,
            x.kind === "task" ? iso(x.dueDays ?? 1) : null,
            x.kind === "task" ? v.userId : "",
            v.userId,
            v.name,
          ],
        );
      }
    }
  }
  return { added: true };
}

/** Admin only. Removes every demo account (cascades to its contacts, opportunities, activities). */
export async function clearDemo(q: Query, v: CrmViewer): Promise<{ removed: number }> {
  if (!v.isAdmin) throw new CrmError("Only a CRM admin can remove demo data.");
  const rows = await q(`delete from crm_accounts where shop_id = $1 and is_demo = true returning id`, [v.shopId]);
  return { removed: rows.length };
}
