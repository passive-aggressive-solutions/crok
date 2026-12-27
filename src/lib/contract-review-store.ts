import { assertProposalEditable } from "./accepted-estimate-lock.ts";
import {
  canEditApprovalSettings,
  settingsWriteShop,
  type Query,
  type SettingsActor,
} from "./approvals-settings.ts";
import {
  CONTRACT_REVIEW_PDF_NAME,
  cleanAnswers,
  cleanRank,
  cleanReviewDate,
  cleanTiers,
  contractTierRecipients,
  ContractReviewError,
  DEFAULT_ROLE_RANK,
  eligibleSigners,
  exactReviewHours,
  maySignReview,
  reviewAcceptGate,
  reviewHours,
  roleListKey,
  roleMeetsSlot,
  roundReviewHours,
  signatureHold,
  signerChoice,
  slotRankFloor,
  tierForAmount,
  tierProblems,
  type ReviewAnswers,
  type ReviewGate,
  type ReviewHourLine,
  type ReviewSignature,
  type ReviewSignerChoice,
  type ReviewSlot,
  type SignerPerson,
  type Tier,
} from "./contract-review-core.ts";
import { civilDate } from "./estimate-due.ts";
import { isUniqueViolation } from "./job-guard-core.ts";
import { money } from "./money.ts";
import { contractFormCompanyName } from "./proposal-layout-core.ts";

/**
 * Read and write contract review tiers and role ranks.
 * The platform developer writes the company default tiers. Ranks stay on the shop.
 */

export type ContractRole = { slug: string; label: string; rank: number | null };

export type ContractReviewSettings = {
  ready: boolean;
  canEdit: boolean;
  writesCompanyDefault: boolean;
  required: boolean;
  tiers: Tier[];
  roles: ContractRole[];
};

const EMPTY: ContractReviewSettings = {
  ready: true,
  canEdit: false,
  writesCompanyDefault: false,
  required: true,
  tiers: [],
  roles: [],
};

export function relationMissing(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01") return true;
  const message = err instanceof Error ? err.message : "";
  return /relation .* does not exist/i.test(message);
}

function columnMissing(err: unknown): boolean {
  if (relationMissing(err)) return true;
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /column .* does not exist/i.test(message);
}

function asRoles(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asBool(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function asRank(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

type SettingsRow = { shop_id: string; required: boolean };
type TierRow = {
  sort_order: number;
  ceiling: number | null;
  inclusive: boolean;
  sig1_roles: unknown;
  sig2_roles: unknown;
  external: boolean;
};

async function readSettings(q: Query, shopId: string): Promise<{ required: boolean; fromShop: string } | null> {
  const rows = await q<SettingsRow>(
    `select shop_id, required from contract_review_settings where shop_id = any($1::text[])`,
    [[shopId, "*"]],
  );
  const row = rows.find((item) => item.shop_id === shopId) ?? rows.find((item) => item.shop_id === "*");
  if (!row) return null;
  return { required: asBool(row.required), fromShop: row.shop_id };
}

async function readTiers(q: Query, shopId: string): Promise<Tier[]> {
  const rows = await q<TierRow>(
    `select sort_order, ceiling, inclusive, sig1_roles, sig2_roles, external
       from contract_review_tiers where shop_id = $1 order by sort_order`,
    [shopId],
  );
  return cleanTiers(
    rows.map((row) => ({
      sortOrder: Number(row.sort_order),
      ceiling: row.ceiling == null ? null : Number(row.ceiling),
      inclusive: asBool(row.inclusive),
      sig1Roles: asRoles(row.sig1_roles),
      sig2Roles: asRoles(row.sig2_roles),
      external: asBool(row.external),
    })),
  );
}

async function readRoles(q: Query, shopId: string): Promise<ContractRole[]> {
  const rows = await q<{ slug: string; label: string; rank: number | null }>(
    `select slug, label, rank from shop_roles where shop_id = $1 order by label, slug`,
    [shopId],
  );
  return rows.map((row) => ({ slug: row.slug, label: row.label || row.slug, rank: asRank(row.rank) }));
}

export async function loadContractReview(q: Query, actor: SettingsActor): Promise<ContractReviewSettings> {
  const canEdit = canEditApprovalSettings(actor);
  if (!canEdit) return EMPTY;
  const tierShop = actor.platformDeveloper ? "*" : actor.shopId;
  try {
    const settings = await readSettings(q, tierShop);
    let tiers = await readTiers(q, settings?.fromShop ?? tierShop);
    if (!tiers.length && tierShop !== "*") tiers = await readTiers(q, "*");
    const roles = actor.shopId && actor.shopId !== "*" ? await readRoles(q, actor.shopId) : [];
    return {
      ready: true,
      canEdit: true,
      writesCompanyDefault: actor.platformDeveloper,
      required: settings?.required ?? true,
      tiers,
      roles,
    };
  } catch (err) {
    if (!relationMissing(err)) throw err;
    return { ...EMPTY, ready: false, canEdit: true, writesCompanyDefault: actor.platformDeveloper };
  }
}

export async function saveContractReview(
  q: Query,
  actor: SettingsActor,
  input: { required: boolean; tiers: unknown; ranks: { slug: string; rank: number | null }[] },
): Promise<ContractReviewSettings> {
  const tierShop = settingsWriteShop(actor);
  const tiers = cleanTiers(input.tiers);
  const problems = tierProblems(tiers);
  if (problems.length) throw new ContractReviewError(problems.join(" "));
  const slugs = input.ranks.map((row) => row.slug.trim());
  if (new Set(slugs).size !== slugs.length) throw new ContractReviewError("A role is listed twice.");
  const ranks = input.ranks.map((row) => ({ slug: row.slug.trim(), rank: cleanRank(row.rank) }));
  const rankShop = actor.shopId;
  if (ranks.length) {
    if (!rankShop || rankShop === "*") throw new ContractReviewError("Role ranks belong to a shop.");
    const found = await q<{ slug: string }>(
      `select slug from shop_roles where shop_id = $1 and slug = any($2::text[])`,
      [rankShop, slugs],
    );
    if (found.length !== slugs.length) throw new ContractReviewError("That role is not on this shop.");
  }
  await q(
    `insert into contract_review_settings (shop_id, required, updated_by)
     values ($1, $2, $3)
     on conflict (shop_id) do update
       set required = excluded.required, updated_by = excluded.updated_by, updated_at = now()`,
    [tierShop, input.required, actor.userId],
  );
  await q(`delete from contract_review_tiers where shop_id = $1`, [tierShop]);
  for (const tier of tiers) {
    await q(
      `insert into contract_review_tiers
         (shop_id, sort_order, ceiling, inclusive, sig1_roles, sig2_roles, external)
       values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
      [tierShop, tier.sortOrder, tier.ceiling, tier.inclusive, JSON.stringify(tier.sig1Roles), JSON.stringify(tier.sig2Roles), tier.external],
    );
  }
  for (const row of ranks) {
    await q(`update shop_roles set rank = $3 where shop_id = $1 and slug = $2`, [rankShop, row.slug, row.rank]);
  }
  return loadContractReview(q, actor);
}

type ReviewRow = {
  id: number;
  revision_id: number;
  project_id: number;
  status: string;
  amount: number;
  eng_inhouse_hours: number;
  eng_onsite_hours: number;
  shop_hours: number;
  proposal_number: string;
  project_name: string;
  customer_name: string;
  scope: string;
  scope_text?: string | null;
  answers: unknown;
  bid_due: string | null;
  engineering_on: string | null;
  install_on: string | null;
  shop_est_on: string | null;
  credit_on: string | null;
  created_at: string;
};

export type ContractReviewForm = {
  id: number;
  revisionId: number;
  projectId: number;
  status: string;
  amount: number;
  engInhouseHours: number;
  engOnsiteHours: number;
  shopHours: number;
  proposalNumber: string;
  projectName: string;
  customerName: string;
  scope: string;
  /** Scope of work copied from the estimate. Empty on a review frozen before that text was stored. */
  scopeText: string;
  answers: ReviewAnswers;
  /** True when this form is the unpublished working copy and derived fields follow the estimate. */
  working: boolean;
  /** True when this form is the published revision's snapshot and no longer follows the estimate. */
  frozen: boolean;
  bidDue: string | null;
  engineeringOn: string | null;
  installOn: string | null;
  shopEstOn: string | null;
  creditOn: string | null;
  createdAt: string;
  gate: ReviewGate;
  signatures: { slot: ReviewSlot; userId: string; roleLabel: string; rank: number | null; signedAt: string }[];
  canSign: Record<ReviewSlot, boolean>;
  signers: { sig1: ReviewSignerChoice[]; sig2: ReviewSignerChoice[] };
  requested: { sig1: string | null; sig2: string | null };
};

function asDate(value: unknown): string | null {
  return civilDate(value);
}

const EMPTY_SIGNERS: ContractReviewForm["signers"] = { sig1: [], sig2: [] };
const EMPTY_REQUESTED: ContractReviewForm["requested"] = { sig1: null, sig2: null };

function mapReview(
  row: ReviewRow,
  gate: ReviewGate,
  signatures: ContractReviewForm["signatures"] = [],
  canSign: ContractReviewForm["canSign"] = { sig1: false, sig2: false, external: false },
  signers: ContractReviewForm["signers"] = EMPTY_SIGNERS,
  requested: ContractReviewForm["requested"] = EMPTY_REQUESTED,
): ContractReviewForm {
  return {
    id: Number(row.id),
    revisionId: Number(row.revision_id),
    projectId: Number(row.project_id),
    status: row.status,
    amount: Number(row.amount) || 0,
    engInhouseHours: roundReviewHours(Number(row.eng_inhouse_hours) || 0),
    engOnsiteHours: roundReviewHours(Number(row.eng_onsite_hours) || 0),
    shopHours: roundReviewHours(Number(row.shop_hours) || 0),
    proposalNumber: row.proposal_number,
    projectName: row.project_name,
    customerName: row.customer_name,
    scope: row.scope,
    scopeText: String(row.scope_text ?? ""),
    working: false,
    frozen: false,
    answers: cleanAnswers(row.answers),
    bidDue: asDate(row.bid_due),
    engineeringOn: asDate(row.engineering_on),
    installOn: asDate(row.install_on),
    shopEstOn: asDate(row.shop_est_on),
    creditOn: asDate(row.credit_on),
    createdAt: String(row.created_at ?? ""),
    gate,
    signatures,
    canSign,
    signers,
    requested,
  };
}

async function shopRequired(q: Query, shopId: string): Promise<boolean> {
  const rows = await q<{ shop_id: string; required: boolean }>(
    `select shop_id, required from contract_review_settings where shop_id = any($1::text[])`,
    [[shopId, "*"]],
  ).catch(() => [] as { shop_id: string; required: boolean }[]);
  const row = rows.find((item) => item.shop_id === shopId) ?? rows.find((item) => item.shop_id === "*");
  if (!row) return true;
  return row.required === true || row.required === ("t" as unknown);
}

async function shopTiers(q: Query, shopId: string): Promise<Tier[]> {
  let tiers = await readTiers(q, shopId).catch(() => [] as Tier[]);
  if (!tiers.length && shopId !== "*") tiers = await readTiers(q, "*").catch(() => [] as Tier[]);
  return tiers;
}

type ReviewSnapshot = {
  amount: number;
  engInhouse: number;
  engOnsite: number;
  shop: number;
  proposalNumber: string;
  projectName: string;
  customerName: string;
  scopeText: string;
};

type PriorReview = {
  id: number;
  amount: number;
  eng_inhouse_hours: number;
  eng_onsite_hours: number;
  shop_hours: number;
  answers?: unknown;
  engineering_on?: string | null;
  install_on?: string | null;
  shop_est_on?: string | null;
  credit_on?: string | null;
};

function notNullViolation(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("code" in err)) return false;
  return String((err as { code?: unknown }).code ?? "") === "23502";
}

function reviewSnapshot(input: {
  amount: number;
  proposalNumber: string;
  projectName: string;
  customerName: string;
  scopeText?: string;
  lines: readonly ReviewHourLine[];
}): ReviewSnapshot {
  const hours = exactReviewHours(input.lines);
  return {
    amount: money(input.amount),
    engInhouse: hours.engInhouse,
    engOnsite: hours.engOnsite,
    shop: hours.shop,
    proposalNumber: input.proposalNumber.slice(0, 80),
    projectName: input.projectName.slice(0, 200),
    customerName: input.customerName.slice(0, 200),
    scopeText: (input.scopeText ?? "").slice(0, 20000),
  };
}

function snapshotChanged(prior: PriorReview, snap: ReviewSnapshot): boolean {
  return (
    money(Number(prior.amount) || 0) !== snap.amount ||
    roundReviewHours(Number(prior.eng_inhouse_hours) || 0) !== roundReviewHours(snap.engInhouse) ||
    roundReviewHours(Number(prior.eng_onsite_hours) || 0) !== roundReviewHours(snap.engOnsite) ||
    roundReviewHours(Number(prior.shop_hours) || 0) !== roundReviewHours(snap.shop)
  );
}

async function previousPublishedReview(q: Query, projectId: number, revisionId: number): Promise<PriorReview | null> {
  try {
    const rows = await q<PriorReview>(
      `select id, amount, eng_inhouse_hours, eng_onsite_hours, shop_hours, answers,
              engineering_on::text as engineering_on, install_on::text as install_on,
              shop_est_on::text as shop_est_on, credit_on::text as credit_on
         from contract_reviews
        where project_id = $1 and revision_id is not null and revision_id <> $2
        order by id desc
        limit 1`,
      [projectId, revisionId],
    );
    return rows[0] ?? null;
  } catch (err) {
    if (!columnMissing(err) && !relationMissing(err)) throw err;
    const rows = await q<PriorReview>(
      `select id, amount, eng_inhouse_hours, eng_onsite_hours, shop_hours
         from contract_reviews
        where project_id = $1 and revision_id <> $2
        order by id desc
        limit 1`,
      [projectId, revisionId],
    ).catch(() => [] as PriorReview[]);
    return rows[0] ?? null;
  }
}

/** Bind the working form to this revision and store the derived snapshot. Answers stay. */
async function attachWorkingReview(q: Query, projectId: number, revisionId: number, snap: ReviewSnapshot): Promise<number | null> {
  const params = [
    projectId,
    revisionId,
    snap.amount,
    snap.engInhouse,
    snap.engOnsite,
    snap.shop,
    snap.proposalNumber,
    snap.projectName,
    snap.customerName,
    snap.scopeText,
  ];
  const write = async (sql: string, values: unknown[]) => {
    const rows = await q<{ id: number }>(sql, values);
    return rows[0] ? Number(rows[0].id) : null;
  };
  try {
    return await write(
      `update contract_reviews
          set revision_id = $2, amount = $3, eng_inhouse_hours = $4, eng_onsite_hours = $5, shop_hours = $6,
              proposal_number = $7, project_name = $8, customer_name = $9, scope_text = $10, updated_at = now()
        where project_id = $1 and revision_id is null
        returning id`,
      params,
    );
  } catch (err) {
    if (!columnMissing(err)) throw err;
  }
  try {
    return await write(
      `update contract_reviews
          set revision_id = $2, amount = $3, eng_inhouse_hours = $4, eng_onsite_hours = $5, shop_hours = $6,
              proposal_number = $7, project_name = $8, customer_name = $9, updated_at = now()
        where project_id = $1 and revision_id is null
        returning id`,
      params.slice(0, 9),
    );
  } catch (err) {
    if (!columnMissing(err)) throw err;
  }
  return write(
    `update contract_reviews
        set revision_id = $2, amount = $3, eng_inhouse_hours = $4, eng_onsite_hours = $5, shop_hours = $6,
            proposal_number = $7, project_name = $8, customer_name = $9
      where project_id = $1 and revision_id is null
      returning id`,
    params.slice(0, 9),
  );
}

/**
 * Open a review for a revision that was just published.
 * The working form, when one exists, is frozen onto that revision.
 * Otherwise the new row starts from the prior revision's reviewer answers.
 * A second call for the same revision does nothing.
 */
export async function openContractReview(
  q: Query,
  input: {
    shopId: string;
    projectId: number;
    revisionId: number;
    status: string;
    bidState: string | null | undefined;
    amount: number;
    proposalNumber: string;
    projectName: string;
    customerName: string;
    scopeText?: string;
    lines: readonly ReviewHourLine[];
  },
): Promise<void> {
  assertProposalEditable(input.status, input.bidState);
  const snap = reviewSnapshot(input);
  const prior = await previousPublishedReview(q, input.projectId, input.revisionId);
  const attached = await attachWorkingReview(q, input.projectId, input.revisionId, snap);
  let reviewId = attached;
  if (!reviewId) {
    const answers = JSON.stringify(cleanAnswers(prior?.answers));
    const dates = [
      asDate(prior?.engineering_on),
      asDate(prior?.install_on),
      asDate(prior?.shop_est_on),
      asDate(prior?.credit_on),
    ];
    try {
      const inserted = await q<{ id: number }>(
        `insert into contract_reviews (
           shop_id, project_id, revision_id, amount, eng_inhouse_hours, eng_onsite_hours, shop_hours,
           proposal_number, project_name, customer_name, scope, scope_text, answers,
           engineering_on, install_on, shop_est_on, credit_on
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'new_job', $11, $12::jsonb, $13, $14, $15, $16)
         on conflict (revision_id) do nothing
         returning id`,
        [
          input.shopId,
          input.projectId,
          input.revisionId,
          snap.amount,
          snap.engInhouse,
          snap.engOnsite,
          snap.shop,
          snap.proposalNumber,
          snap.projectName,
          snap.customerName,
          snap.scopeText,
          answers,
          ...dates,
        ],
      );
      reviewId = inserted[0] ? Number(inserted[0].id) : null;
    } catch (err) {
      if (!columnMissing(err)) throw err;
      const inserted = await q<{ id: number }>(
        `insert into contract_reviews (
           shop_id, project_id, revision_id, amount, eng_inhouse_hours, eng_onsite_hours, shop_hours,
           proposal_number, project_name, customer_name, scope
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'new_job')
         on conflict (revision_id) do nothing
         returning id`,
        [
          input.shopId,
          input.projectId,
          input.revisionId,
          snap.amount,
          snap.engInhouse,
          snap.engOnsite,
          snap.shop,
          snap.proposalNumber,
          snap.projectName,
          snap.customerName,
        ],
      );
      reviewId = inserted[0] ? Number(inserted[0].id) : null;
    }
  }
  if (reviewId) {
    await copyEstimateBidDue(q, reviewId);
    const { planWorkOrdersFromReview } = await import("./manufacturing/work-orders.ts");
    await planWorkOrdersFromReview(q, {
      shopId: input.shopId,
      projectId: input.projectId,
      reviewId,
      projectName: input.projectName,
    }).catch(() => null);
  }
  if (!reviewId || !prior) return;
  if (snapshotChanged(prior, snap)) await voidProjectSignatures(q, input.projectId, "value_or_hours");
}

type ReviewerCarry = {
  answers: ReviewAnswers;
  engineeringOn: string | null;
  installOn: string | null;
  shopEstOn: string | null;
  creditOn: string | null;
};

function carryFrom(row: { answers?: unknown; engineering_on?: string | null; install_on?: string | null; shop_est_on?: string | null; credit_on?: string | null } | undefined): ReviewerCarry {
  return {
    answers: cleanAnswers(row?.answers),
    engineeringOn: asDate(row?.engineering_on),
    installOn: asDate(row?.install_on),
    shopEstOn: asDate(row?.shop_est_on),
    creditOn: asDate(row?.credit_on),
  };
}

function carryHasReviewerInput(carry: ReviewerCarry): boolean {
  const dated = carry.engineeringOn || carry.installOn || carry.shopEstOn || carry.creditOn;
  const answered = Object.values(carry.answers).some((item) => item.choice || item.comment.trim());
  return Boolean(dated || answered);
}

/**
 * The unpublished revision's form. Answers and reviewer dates come from the
 * latest published review on the source estimate. Derived values stay empty
 * here; the working form reads them from the estimate. A second call keeps
 * the answers already stored.
 */
export async function seedWorkingContractReview(
  q: Query,
  shopId: string,
  projectId: number,
  sourceProjectId = projectId,
): Promise<void> {
  try {
    const existing = await q<{ id: number }>(
      `select id from contract_reviews where project_id = $1 and revision_id is null limit 1`,
      [projectId],
    );
    if (existing[0]) return;
    const prior = await q<{ answers: unknown; engineering_on: string | null; install_on: string | null; shop_est_on: string | null; credit_on: string | null }>(
      `select c.answers, c.engineering_on::text as engineering_on, c.install_on::text as install_on,
              c.shop_est_on::text as shop_est_on, c.credit_on::text as credit_on
         from contract_reviews c
         join estimate_revisions r on r.id = c.revision_id
        where c.project_id = $1
        order by r.rev desc, c.id desc
        limit 1`,
      [sourceProjectId],
    );
    const carry = carryFrom(prior[0]);
    if (!carryHasReviewerInput(carry)) return;
    await q(
      `insert into contract_reviews (
         shop_id, project_id, revision_id, status, answers, engineering_on, install_on, shop_est_on, credit_on
       ) values ($1, $2, null, 'open', $3::jsonb, $4, $5, $6, $7)`,
      [shopId, projectId, JSON.stringify(carry.answers), carry.engineeringOn, carry.installOn, carry.shopEstOn, carry.creditOn],
    );
  } catch (err) {
    if (relationMissing(err) || columnMissing(err) || notNullViolation(err) || isUniqueViolation(err)) return;
    throw err;
  }
}

export async function voidReviewSignatures(q: Query, reviewId: number, reason: string): Promise<void> {
  await q(
    `update contract_review_signatures
        set voided_at = now(), voided_reason = $2
      where review_id = $1 and voided_at is null`,
    [reviewId, reason.slice(0, 80)],
  ).catch(() => []);
  await q(
    `update contract_reviews
        set status = case when status = 'locked' then 'open' else status end,
            sig1_user_id = null,
            sig2_user_id = null,
            updated_at = now()
      where id = $1`,
    [reviewId],
  ).catch(async (err) => {
    if (!columnMissing(err)) throw err;
    await q(`update contract_reviews set status = 'open' where id = $1 and status = 'locked'`, [reviewId]).catch(() => []);
  });
}

export async function voidProjectSignatures(q: Query, projectId: number, reason: string): Promise<void> {
  const rows = await q<{ id: number }>(`select id from contract_reviews where project_id = $1`, [projectId]).catch(() => []);
  for (const row of rows) await voidReviewSignatures(q, Number(row.id), reason);
  await q(`delete from attachments where project_id = $1 and filename = $2`, [projectId, CONTRACT_REVIEW_PDF_NAME]).catch(() => []);
}

async function reviewSignatures(q: Query, reviewId: number): Promise<ReviewSignature[]> {
  const rows = await q<{ slot: ReviewSlot; user_id: string; voided_at: string | null }>(
    `select slot, user_id, voided_at from contract_review_signatures where review_id = $1`,
    [reviewId],
  ).catch(() => [] as { slot: ReviewSlot; user_id: string; voided_at: string | null }[]);
  return rows.map((row) => ({ slot: row.slot, userId: row.user_id, voided: row.voided_at != null }));
}

async function legacyDecision(q: Query, revisionId: number): Promise<{ status: "approved" | "rejected" | null; reason: string }> {
  const rows = await q<{ status: string; reason: string }>(
    `select status, reason from estimate_signoffs where revision_id = $1`,
    [revisionId],
  ).catch(() => [] as { status: string; reason: string }[]);
  const status = rows[0]?.status === "approved" || rows[0]?.status === "rejected" ? rows[0].status : null;
  return { status, reason: rows[0]?.reason ?? "" };
}

export async function gateForRevision(q: Query, shopId: string, revisionId: number): Promise<ReviewGate & { hasReview: boolean }> {
  const required = await shopRequired(q, shopId);
  const tiers = await shopTiers(q, shopId);
  const legacy = await legacyDecision(q, revisionId);
  const reviews = await q<ReviewRow>(`select * from contract_reviews where revision_id = $1`, [revisionId]).catch(() => [] as ReviewRow[]);
  const review = reviews[0];
  const signatures = review ? await reviewSignatures(q, Number(review.id)) : [];
  const gate = reviewAcceptGate({
    required,
    amount: review ? Number(review.amount) || 0 : 0,
    tiers,
    answers: cleanAnswers(review?.answers),
    legacy: legacy.status,
    legacyReason: legacy.reason,
    hasReview: Boolean(review),
    signatures,
  });
  return { ...gate, hasReview: Boolean(review) };
}

export async function assertContractReview(q: Query, shopId: string, revisionId: number): Promise<void> {
  const gate = await gateForRevision(q, shopId, revisionId);
  if (!gate.ok) throw new Error(gate.reason);
}

export async function assertContractReviewForProject(q: Query, shopId: string, projectId: number): Promise<void> {
  const rows = await q<{ id: number }>(
    `select id from estimate_revisions
      where project_id = $1 and status = 'published'
      order by rev desc limit 1`,
    [projectId],
  );
  if (!rows[0]) throw new Error("Publish a revision before accepting this estimate.");
  await assertContractReview(q, shopId, Number(rows[0].id));
}

export type ReviewHeader = {
  companyName: string;
  manualLabel: string;
  documentLabel: string;
  approvedBy: string;
  revisionOn: string | null;
  logoId: number | null;
};

export async function reviewHeader(q: Query, shopId: string): Promise<ReviewHeader> {
  const settings = await q<{
    shop_id: string;
    manual_label: string;
    document_label: string;
    approved_by: string;
    revision_on: string | null;
    print_logo_id: number | null;
  }>(
    `select shop_id, manual_label, document_label, approved_by, revision_on::text as revision_on, print_logo_id
       from contract_review_settings where shop_id = any($1::text[])`,
    [[shopId, "*"]],
  ).catch(() => []);
  const row = settings.find((item) => item.shop_id === shopId) ?? settings.find((item) => item.shop_id === "*");
  const company = await q<{ name: string; shop_id: string }>(`select name, shop_id from company where id = 1`).catch(() => []);
  const named = company[0];
  const companyName = contractFormCompanyName(named ? { name: named.name, shopId: named.shop_id } : null);
  return {
    companyName,
    manualLabel: row?.manual_label || "Forms",
    documentLabel: row?.document_label || "Contract Form",
    approvedBy: row?.approved_by || "",
    revisionOn: row?.revision_on ? String(row.revision_on).slice(0, 10) : null,
    logoId: row?.print_logo_id ?? null,
  };
}

async function signatureCards(q: Query, reviewId: number): Promise<ContractReviewForm["signatures"]> {
  const rows = await q<{ slot: ReviewSlot; user_id: string; role_label: string; rank: number | null; signed_at: string }>(
    `select slot, user_id, role_label, rank, signed_at::text as signed_at
       from contract_review_signatures
      where review_id = $1 and voided_at is null
      order by signed_at`,
    [reviewId],
  ).catch(() => []);
  return rows.map((row) => ({
    slot: row.slot,
    userId: row.user_id,
    roleLabel: row.role_label,
    rank: row.rank == null ? null : Number(row.rank),
    signedAt: String(row.signed_at),
  }));
}

async function requestedSignerIds(q: Query, reviewId: number): Promise<ContractReviewForm["requested"]> {
  try {
    const rows = await q<{ sig1_user_id: string | null; sig2_user_id: string | null }>(
      `select sig1_user_id, sig2_user_id from contract_reviews where id = $1`,
      [reviewId],
    );
    const row = rows[0];
    return {
      sig1: row?.sig1_user_id ? String(row.sig1_user_id) : null,
      sig2: row?.sig2_user_id ? String(row.sig2_user_id) : null,
    };
  } catch (err) {
    if (columnMissing(err)) return { ...EMPTY_REQUESTED };
    throw err;
  }
}

async function shopSignerPeople(q: Query, shopId: string): Promise<SignerPerson[]> {
  const rows = await q<{ user_id: string; name: string; slug: string; label: string; rank: number | null; active: boolean }>(
    `select e.user_id, coalesce(e.name, '') as name, e.role as slug,
            coalesce(nullif(btrim(r.label), ''), e.role) as label, r.rank, e.active
       from employees e
       left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
      where e.shop_id = $1 and coalesce(btrim(e.user_id), '') <> ''
      order by e.name, e.user_id`,
    [shopId],
  ).catch((err) => {
    if (columnMissing(err) || relationMissing(err)) return [] as { user_id: string; name: string; slug: string; label: string; rank: number | null; active: boolean }[];
    throw err;
  });
  return rows.map((row) => ({
    userId: row.user_id,
    name: row.name || "",
    roleSlug: row.slug,
    roleLabel: row.label || row.slug,
    rank: row.rank == null ? null : Number(row.rank),
    active: row.active !== false && row.active !== ("f" as unknown),
  }));
}

async function signerChoices(
  q: Query,
  shopId: string,
  amount: number,
  authors: readonly (string | null | undefined)[],
  requested: ContractReviewForm["requested"],
  signed: ContractReviewForm["signatures"],
): Promise<ContractReviewForm["signers"]> {
  const tiers = await shopTiers(q, shopId);
  const tier = tierForAmount(tiers, amount);
  const hold = signatureHold(tier);
  const roles = await shopRoleRanks(q, shopId);
  const rankOf = (key: string) => rankOfRole(key, roles);
  const people = await shopSignerPeople(q, shopId);
  const other = (slot: "sig1" | "sig2") => {
    const pair = slot === "sig1" ? "sig2" : "sig1";
    return signed.find((row) => row.slot === pair)?.userId || requested[pair] || null;
  };
  const forSlot = (slot: "sig1" | "sig2") => {
    if (!hold.slots.includes(slot)) return [];
    const listed = slot === "sig1" ? (tier?.sig1Roles ?? []) : (tier?.sig2Roles ?? []);
    const floor = slotRankFloor(listed, rankOf);
    return eligibleSigners({ people, listed, floor, authors, exceptUserId: other(slot) }).map(signerChoice);
  };
  return { sig1: forSlot("sig1"), sig2: forSlot("sig2") };
}

/** Lock once every required signature is in and the considerations can be accepted. A blank form stays open so those answers can still be saved. */
async function lockIfComplete(q: Query, shopId: string, reviewId: number): Promise<void> {
  const rows = await q<{ revision_id: number; status: string }>(
    `select revision_id, status from contract_reviews where id = $1 and shop_id = $2`,
    [reviewId, shopId],
  );
  const row = rows[0];
  if (!row || row.status !== "open") return;
  const gate = await gateForRevision(q, shopId, Number(row.revision_id));
  if (!gate.ok || !gate.slots.length) return;
  await q(
    `update contract_reviews set status = 'locked', updated_at = now() where id = $1 and shop_id = $2 and status = 'open'`,
    [reviewId, shopId],
  );
}

/** People the published amount's contract-review tier can ask to sign. */
export async function publishedReviewRecipients(
  q: Query,
  shopId: string,
  amount: number,
  authors: readonly (string | null | undefined)[],
): Promise<string[]> {
  const tiers = await shopTiers(q, shopId);
  const roles = await shopRoleRanks(q, shopId);
  const people = await shopSignerPeople(q, shopId);
  return contractTierRecipients({
    tiers,
    amount,
    people,
    authors,
    rankOf: (key) => rankOfRole(key, roles),
  });
}

/** Values the working form reads from the estimate. Money is already to the cent. */
export type ReviewLive = {
  status?: string | null;
  bidState?: string | null;
  amount: number;
  proposalNumber: string;
  projectName: string;
  customerName: string;
  scopeText: string;
  bidDue: string | null;
  lines: readonly ReviewHourLine[];
};

type ReviewMode = "draft" | "frozen" | "legacy";

function reviewModeOf(status: string | null | undefined, bidState: string | null | undefined): Exclude<ReviewMode, "legacy"> {
  if (status && status !== "estimate") return "frozen";
  const state = bidState == null || bidState === "" ? "draft" : bidState;
  return state === "draft" ? "draft" : "frozen";
}

async function reviewMode(q: Query, projectId: number, live?: ReviewLive): Promise<ReviewMode> {
  if (live && (live.status != null || live.bidState !== undefined)) return reviewModeOf(live.status, live.bidState);
  try {
    const rows = await q<{ status: string | null; bid_state: string | null }>(
      `select status, bid_state from projects where id = $1`,
      [projectId],
    );
    if (!rows[0]) return "legacy";
    return reviewModeOf(rows[0].status, rows[0].bid_state);
  } catch (err) {
    if (columnMissing(err) || relationMissing(err)) return "legacy";
    throw err;
  }
}

function blankReviewRow(projectId: number): ReviewRow {
  return {
    id: 0,
    revision_id: 0,
    project_id: projectId,
    status: "open",
    amount: 0,
    eng_inhouse_hours: 0,
    eng_onsite_hours: 0,
    shop_hours: 0,
    proposal_number: "",
    project_name: "",
    customer_name: "",
    scope: "new_job",
    scope_text: "",
    answers: {},
    bid_due: null,
    engineering_on: null,
    install_on: null,
    shop_est_on: null,
    credit_on: null,
    created_at: "",
  };
}

const OPEN_GATE: ReviewGate = { ok: true, reason: "", signatureNote: "", slots: [] };

async function loadBoundReview(q: Query, shopId: string, projectId: number, viewerId: string): Promise<ContractReviewForm | null> {
  const rows = await q<ReviewRow>(
    `select c.* from contract_reviews c
       join estimate_revisions r on r.id = c.revision_id
      where c.project_id = $1 and r.rev = (select max(x.rev) from estimate_revisions x where x.project_id = c.project_id)
      order by c.id desc limit 1`,
    [projectId],
  );
  const row = rows[0];
  if (!row) return null;
  const gate = await gateForRevision(q, shopId, Number(row.revision_id));
  const signatures = await signatureCards(q, Number(row.id));
  const canSign = viewerId ? await slotsViewerCanSign(q, shopId, Number(row.id), viewerId) : { sig1: false, sig2: false, external: false };
  const requested = await requestedSignerIds(q, Number(row.id));
  const authors = await q<{ created_by: string | null; published_by: string | null }>(
    `select p.created_by, r.published_by
       from contract_reviews c
       join projects p on p.id = c.project_id
       join estimate_revisions r on r.id = c.revision_id
      where c.id = $1`,
    [row.id],
  ).catch(() => [] as { created_by: string | null; published_by: string | null }[]);
  const signers = await signerChoices(q, shopId, Number(row.amount) || 0, [authors[0]?.created_by, authors[0]?.published_by], requested, signatures);
  return mapReview(row, gate, signatures, canSign, signers, requested);
}

async function overlayProjectText(q: Query, form: ContractReviewForm, projectId: number): Promise<void> {
  try {
    const rows = await q<{ name: string; client: string; number: string; description: string }>(
      `select name, client, number, description from projects where id = $1`,
      [projectId],
    );
    const row = rows[0];
    if (!row) return;
    form.projectName = row.name ?? "";
    form.customerName = row.client ?? "";
    form.proposalNumber = row.number ?? "";
    form.scopeText = row.description ?? "";
  } catch (err) {
    if (!columnMissing(err) && !relationMissing(err)) throw err;
    try {
      const rows = await q<{ name: string; client: string; number: string }>(
        `select name, client, number from projects where id = $1`,
        [projectId],
      );
      const row = rows[0];
      if (!row) return;
      form.projectName = row.name ?? "";
      form.customerName = row.client ?? "";
      form.proposalNumber = row.number ?? "";
    } catch (err2) {
      if (!columnMissing(err2) && !relationMissing(err2)) throw err2;
    }
  }
}

async function overlayLineHours(q: Query, form: ContractReviewForm, projectId: number): Promise<void> {
  try {
    const rows = await q<{ qty: number; eng_hours: number; eng_ot_hours: number; su_db_hours: number; su_db_ot_hours: number; shop_hours: number; shop_wire_hours: number }>(
      `select qty, eng_hours, eng_ot_hours, su_db_hours, su_db_ot_hours, shop_hours, shop_wire_hours
         from line_items where project_id = $1`,
      [projectId],
    );
    const hours = reviewHours(
      rows.map((row) => ({
        qty: Number(row.qty) || 0,
        engHours: Number(row.eng_hours) || 0,
        engOtHours: Number(row.eng_ot_hours) || 0,
        suDbHours: Number(row.su_db_hours) || 0,
        suDbOtHours: Number(row.su_db_ot_hours) || 0,
        shopHours: Number(row.shop_hours) || 0,
        shopWireHours: Number(row.shop_wire_hours) || 0,
      })),
    );
    form.engInhouseHours = hours.engInhouse;
    form.engOnsiteHours = hours.engOnsite;
    form.shopHours = hours.shop;
  } catch (err) {
    if (!columnMissing(err) && !relationMissing(err)) throw err;
  }
}

function applyLive(form: ContractReviewForm, live: ReviewLive): void {
  const hours = reviewHours(live.lines);
  form.amount = money(live.amount);
  form.proposalNumber = live.proposalNumber.slice(0, 80);
  form.projectName = live.projectName.slice(0, 200);
  form.customerName = live.customerName.slice(0, 200);
  form.scopeText = live.scopeText.slice(0, 20000);
  form.bidDue = live.bidDue;
  form.engInhouseHours = hours.engInhouse;
  form.engOnsiteHours = hours.engOnsite;
  form.shopHours = hours.shop;
}

async function workingGate(q: Query, shopId: string, amount: number, answers: ReviewAnswers): Promise<ReviewGate> {
  const required = await shopRequired(q, shopId);
  const tiers = await shopTiers(q, shopId);
  return reviewAcceptGate({
    required,
    amount,
    tiers,
    answers,
    legacy: null,
    hasReview: true,
    signatures: [],
  });
}

/** Unpublished revision. Derived fields come from the estimate. Answers stay on the working row. */
async function loadWorkingReview(q: Query, shopId: string, projectId: number, live?: ReviewLive): Promise<ContractReviewForm> {
  let row: ReviewRow | undefined;
  let carried = false;
  try {
    const working = await q<ReviewRow>(
      `select * from contract_reviews where project_id = $1 and revision_id is null order by id desc limit 1`,
      [projectId],
    );
    row = working[0];
  } catch (err) {
    if (!relationMissing(err)) throw err;
  }
  if (!row) {
    try {
      const prior = await q<ReviewRow>(
        `select c.* from contract_reviews c
           join estimate_revisions r on r.id = c.revision_id
          where c.project_id = $1
          order by r.rev desc, c.id desc
          limit 1`,
        [projectId],
      );
      if (prior[0]) {
        row = prior[0];
        carried = true;
      }
    } catch (err) {
      if (!relationMissing(err)) throw err;
    }
  }
  const form = mapReview(row ?? blankReviewRow(projectId), OPEN_GATE);
  if (!row || carried) {
    form.id = 0;
    form.revisionId = 0;
    form.status = "open";
  }
  form.signatures = [];
  form.canSign = { sig1: false, sig2: false, external: false };
  form.requested = { ...EMPTY_REQUESTED };
  form.signers = { sig1: [], sig2: [] };
  await overlayProjectText(q, form, projectId);
  await overlayLineHours(q, form, projectId);
  const due = await projectBidDue(q, projectId);
  if (due !== undefined) form.bidDue = due;
  if (live) applyLive(form, live);
  form.working = true;
  form.frozen = false;
  form.gate = await workingGate(q, shopId, form.amount, form.answers);
  return form;
}

export async function loadProjectReview(
  q: Query,
  shopId: string,
  projectId: number,
  viewerId = "",
  live?: ReviewLive,
): Promise<ContractReviewForm | null> {
  const mode = await reviewMode(q, projectId, live);
  if (mode === "draft") return loadWorkingReview(q, shopId, projectId, live);
  const form = await loadBoundReview(q, shopId, projectId, viewerId);
  if (!form) return null;
  if (mode === "legacy") {
    const due = await projectBidDue(q, projectId);
    if (due !== undefined) form.bidDue = due;
  }
  form.frozen = mode === "frozen";
  form.working = false;
  return form;
}

/**
 * The estimate column is the bid due date. A missing column keeps the review
 * row's own date so older test schemas still load. Null on the estimate stays
 * empty: a later save does not have to invent a date.
 */
async function projectBidDue(q: Query, projectId: number): Promise<string | null | undefined> {
  try {
    const rows = await q<{ bid_due: string | null }>(
      `select bid_due::text as bid_due from projects where id = $1`,
      [projectId],
    );
    if (!rows.length) return undefined;
    return asDate(rows[0].bid_due);
  } catch (err) {
    if (columnMissing(err)) return undefined;
    throw err;
  }
}

async function copyEstimateBidDue(q: Query, reviewId: number): Promise<void> {
  try {
    await q(
      `update contract_reviews c
          set bid_due = p.bid_due
         from projects p
        where c.id = $1 and p.id = c.project_id`,
      [reviewId],
    );
  } catch (err) {
    if (!columnMissing(err)) throw err;
  }
}

/** Write the estimate date. A published review keeps the date it froze with. */
export async function syncEstimateBidDue(q: Query, projectId: number, bidDue: string | null): Promise<void> {
  try {
    await q(`update projects set bid_due = $2 where id = $1`, [projectId, bidDue]);
  } catch (err) {
    if (!columnMissing(err)) throw err;
  }
  try {
    await q(
      `update contract_reviews
          set bid_due = $2, updated_at = now()
        where project_id = $1 and revision_id is null`,
      [projectId, bidDue],
    );
  } catch (err) {
    if (!columnMissing(err) && !relationMissing(err)) throw err;
  }
}

/** Last saved copy of the estimate on the working row. A later load still prefers the live estimate. */
async function rememberWorkingDerived(q: Query, projectId: number, live: ReviewLive): Promise<void> {
  const hours = exactReviewHours(live.lines);
  const params = [
    projectId,
    money(live.amount),
    hours.engInhouse,
    hours.engOnsite,
    hours.shop,
    live.proposalNumber.slice(0, 80),
    live.projectName.slice(0, 200),
    live.customerName.slice(0, 200),
    live.scopeText.slice(0, 20000),
    live.bidDue,
  ];
  try {
    await q(
      `update contract_reviews
          set amount = $2, eng_inhouse_hours = $3, eng_onsite_hours = $4, shop_hours = $5,
              proposal_number = $6, project_name = $7, customer_name = $8, scope_text = $9, bid_due = $10
        where project_id = $1 and revision_id is null`,
      params,
    );
  } catch (err) {
    if (!columnMissing(err) && !relationMissing(err)) throw err;
    try {
      await q(
        `update contract_reviews
            set amount = $2, eng_inhouse_hours = $3, eng_onsite_hours = $4, shop_hours = $5,
                proposal_number = $6, project_name = $7, customer_name = $8, bid_due = $9
          where project_id = $1 and revision_id is null`,
        params.slice(0, 9),
      );
    } catch (err2) {
      if (!columnMissing(err2) && !relationMissing(err2)) throw err2;
    }
  }
}

async function insertWorkingAnswers(
  q: Query,
  shopId: string,
  projectId: number,
  answers: ReviewAnswers,
  dates: { engineeringOn: string | null; installOn: string | null; shopEstOn: string | null; creditOn: string | null },
): Promise<void> {
  const params = [shopId, projectId, JSON.stringify(answers), dates.engineeringOn, dates.installOn, dates.shopEstOn, dates.creditOn];
  try {
    await q(
      `insert into contract_reviews (
         shop_id, project_id, revision_id, status, answers, engineering_on, install_on, shop_est_on, credit_on
       ) values ($1, $2, null, 'open', $3::jsonb, $4, $5, $6, $7)`,
      params,
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      await q(
        `update contract_reviews
            set answers = $3::jsonb, engineering_on = $4, install_on = $5, shop_est_on = $6, credit_on = $7, updated_at = now()
          where shop_id = $1 and project_id = $2 and revision_id is null and status = 'open'`,
        params,
      );
      return;
    }
    if (notNullViolation(err) || columnMissing(err) || relationMissing(err)) {
      throw new ContractReviewError("Publish a revision to open the contract review.");
    }
    throw err;
  }
}

export async function saveReviewAnswers(
  q: Query,
  shopId: string,
  projectId: number,
  input: { answers: unknown; bidDue: unknown; engineeringOn: unknown; installOn: unknown; shopEstOn: unknown; creditOn: unknown },
  live?: ReviewLive,
): Promise<ContractReviewForm> {
  const current = await loadProjectReview(q, shopId, projectId, "", live);
  if (!current) throw new ContractReviewError("Publish a revision to open the contract review.");
  if (current.status === "locked") throw new ContractReviewError("This contract review is locked.");
  if (current.frozen) throw new ContractReviewError("This revision is published. The contract form is frozen.");
  if (current.status !== "open") throw new ContractReviewError("This contract review is closed.");
  const answers = cleanAnswers(input.answers);
  const dates = {
    engineeringOn: cleanReviewDate(input.engineeringOn),
    installOn: cleanReviewDate(input.installOn),
    shopEstOn: cleanReviewDate(input.shopEstOn),
    creditOn: cleanReviewDate(input.creditOn),
  };
  if (current.working) {
    if (!current.id) await insertWorkingAnswers(q, shopId, projectId, answers, dates);
    else {
      const saved = await q<{ id: number }>(
        `update contract_reviews
            set answers = $2::jsonb, engineering_on = $3, install_on = $4, shop_est_on = $5, credit_on = $6, updated_at = now()
          where id = $1 and shop_id = $7 and status = 'open' and revision_id is null
          returning id`,
        [current.id, JSON.stringify(answers), dates.engineeringOn, dates.installOn, dates.shopEstOn, dates.creditOn, shopId],
      );
      if (!saved[0]) throw new ContractReviewError("This contract review is locked.");
    }
    if (live) await rememberWorkingDerived(q, projectId, live);
    const loaded = await loadProjectReview(q, shopId, projectId, "", live);
    if (!loaded) throw new ContractReviewError("This contract review is locked.");
    return loaded;
  }
  // A schema without bid state still writes the open review. The estimate date wins when that column exists.
  const fromEstimate = await projectBidDue(q, projectId);
  const bidDue = fromEstimate !== undefined ? fromEstimate : cleanReviewDate(input.bidDue);
  const saved = await q<ReviewRow>(
    `update contract_reviews
        set answers = $2::jsonb, bid_due = $3, engineering_on = $4, install_on = $5, shop_est_on = $6, credit_on = $7, updated_at = now()
      where id = $1 and shop_id = $8 and status = 'open'
      returning *`,
    [current.id, JSON.stringify(answers), bidDue, dates.engineeringOn, dates.installOn, dates.shopEstOn, dates.creditOn, shopId],
  );
  if (!saved[0]) throw new ContractReviewError("This contract review is locked.");
  await lockIfComplete(q, shopId, current.id);
  const loaded = await loadProjectReview(q, shopId, projectId, "", live);
  if (!loaded) throw new ContractReviewError("This contract review is locked.");
  return loaded;
}

export type ReviewQueueItem = {
  revisionId: number;
  ref: string;
  name: string;
  rev: number;
  amount: number;
  detail: string;
  at: string;
};

export async function contractReviewQueue(q: Query, shopId: string, userIds: string[], viewerId: string): Promise<ReviewQueueItem[]> {
  const required = await shopRequired(q, shopId);
  if (!required) return [];
  const tiers = await shopTiers(q, shopId);
  const reviews = await q<ReviewRow & { number: string; rev: number; published_at: string; created_by: string | null; published_by: string | null }>(
    `select c.*, p.number, p.created_by, r.published_by, r.rev, r.published_at::text as published_at
       from contract_reviews c
       join estimate_revisions r on r.id = c.revision_id
       join projects p on p.id = c.project_id
      where p.user_id = any($1::text[]) and p.status = 'estimate' and c.status = 'open'
        and r.rev = (select max(x.rev) from estimate_revisions x where x.project_id = r.project_id)
      order by c.created_at desc
      limit 100`,
    [userIds],
  ).catch(() => [] as (ReviewRow & { number: string; rev: number; published_at: string; created_by: string | null; published_by: string | null })[]);
  const reviewIds = reviews.map((row) => Number(row.id));
  const signed = reviewIds.length
    ? await q<{ review_id: number; slot: ReviewSlot; user_id: string; voided_at: string | null }>(
        `select review_id, slot, user_id, voided_at
           from contract_review_signatures
          where review_id = any($1::int[])`,
        [reviewIds],
      ).catch(() => [] as { review_id: number; slot: ReviewSlot; user_id: string; voided_at: string | null }[])
    : [];
  const byReview = new Map<number, ReviewSignature[]>();
  for (const item of signed) {
    const list = byReview.get(Number(item.review_id)) ?? [];
    list.push({ slot: item.slot, userId: item.user_id, voided: item.voided_at != null });
    byReview.set(Number(item.review_id), list);
  }
  const out: ReviewQueueItem[] = [];
  for (const row of reviews) {
    if (!maySignReview(viewerId, [row.created_by, row.published_by])) continue;
    const gate = reviewAcceptGate({
      required: true,
      amount: Number(row.amount) || 0,
      tiers,
      answers: cleanAnswers(row.answers),
      legacy: null,
      hasReview: true,
      signatures: byReview.get(Number(row.id)) ?? [],
    });
    if (gate.ok) continue;
    out.push({
      revisionId: Number(row.revision_id),
      ref: row.number,
      name: row.project_name || row.number,
      rev: Number(row.rev),
      amount: Number(row.amount) || 0,
      detail: gate.reason,
      at: row.published_at || row.created_at,
    });
  }
  const rejected = await q<{ id: number; number: string; name: string; rev: number; reason: string; decided_at: string; created_by: string | null; published_by: string | null }>(
    `select r.id, p.number, p.name, p.created_by, r.published_by, r.rev, s.reason, s.decided_at::text as decided_at
       from estimate_signoffs s
       join estimate_revisions r on r.id = s.revision_id
       join projects p on p.id = r.project_id
      where s.status = 'rejected' and p.user_id = any($1::text[]) and p.status = 'estimate'
        and r.rev = (select max(x.rev) from estimate_revisions x where x.project_id = r.project_id)
        and not exists (select 1 from contract_reviews c where c.revision_id = r.id)
      order by s.decided_at desc
      limit 50`,
    [userIds],
  ).catch(() => [] as { id: number; number: string; name: string; rev: number; reason: string; decided_at: string; created_by: string | null; published_by: string | null }[]);
  for (const row of rejected) {
    if (!maySignReview(viewerId, [row.created_by, row.published_by])) continue;
    out.push({
      revisionId: Number(row.id),
      ref: row.number,
      name: row.name || row.number,
      rev: Number(row.rev),
      amount: 0,
      detail: row.reason?.trim() || "This revision's sign-off was rejected. Publish a new revision.",
      at: row.decided_at,
    });
  }
  return out;
}

async function shopRoleRanks(q: Query, shopId: string): Promise<{ key: string; rank: number | null }[]> {
  const rows = await q<{ slug: string; label: string; rank: number | null }>(
    `select slug, label, rank from shop_roles where shop_id = $1`,
    [shopId],
  ).catch(() => []);
  return rows.map((row) => ({ key: roleListKey(row.slug, row.label), rank: row.rank == null ? null : Number(row.rank) }));
}

function rankOfRole(key: string, roles: { key: string; rank: number | null }[]): number | null {
  const stored = roles.find((role) => role.key === canonicalKey(key));
  if (stored?.rank != null) return stored.rank;
  return DEFAULT_ROLE_RANK[canonicalKey(key)] ?? null;
}

function canonicalKey(key: string): string {
  return roleListKey(key, key);
}

async function signerRole(q: Query, shopId: string, userId: string): Promise<{ key: string; slug: string; label: string; rank: number | null } | null> {
  const rows = await q<{ slug: string; label: string; rank: number | null }>(
    `select e.role as slug, coalesce(r.label, e.role) as label, r.rank
       from employees e
       left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
      where e.shop_id = $1 and e.user_id = $2 and e.active is not false
      limit 1`,
    [shopId, userId],
  ).catch(() => [] as { slug: string; label: string; rank: number | null }[]);
  const row = rows[0];
  if (!row?.slug) return null;
  const rank = row.rank == null ? (DEFAULT_ROLE_RANK[roleListKey(row.slug, row.label)] ?? null) : Number(row.rank);
  return { key: roleListKey(row.slug, row.label), slug: row.slug, label: row.label || row.slug, rank };
}

export async function slotsViewerCanSign(q: Query, shopId: string, reviewId: number, viewerId: string): Promise<Record<ReviewSlot, boolean>> {
  const none = { sig1: false, sig2: false, external: false };
  const review = await q<{ amount: number; created_by: string | null; published_by: string | null; status: string }>(
    `select c.amount, c.status, p.created_by, r.published_by
       from contract_reviews c
       join projects p on p.id = c.project_id
       join estimate_revisions r on r.id = c.revision_id
      where c.id = $1 and c.shop_id = $2`,
    [reviewId, shopId],
  );
  const row = review[0];
  if (!row || row.status !== "open" || !maySignReview(viewerId, [row.created_by, row.published_by])) return none;
  const tiers = await shopTiers(q, shopId);
  const tier = tierForAmount(tiers, Number(row.amount) || 0);
  const hold = signatureHold(tier);
  const signer = await signerRole(q, shopId, viewerId);
  if (!signer) return none;
  const roles = await shopRoleRanks(q, shopId);
  const taken = await reviewSignatures(q, reviewId);
  const requested = await requestedSignerIds(q, reviewId);
  const other = (slot: ReviewSlot) => taken.find((item) => item.slot !== slot && !item.voided && item.slot !== "external" && item.userId === viewerId);
  const open: Record<ReviewSlot, boolean> = { ...none };
  for (const slot of hold.slots) {
    if (taken.some((item) => item.slot === slot && !item.voided)) continue;
    if (slot !== "external" && other(slot)) continue;
    const asked = slot === "sig1" || slot === "sig2" ? requested[slot] : null;
    if (asked && asked !== viewerId) continue;
    const listed = slot === "sig1" ? (tier?.sig1Roles ?? []) : slot === "sig2" ? (tier?.sig2Roles ?? []) : ["president"];
    const floor = slot === "external" ? (rankOfRole("president", roles) ?? DEFAULT_ROLE_RANK.president) : slotRankFloor(listed, (key) => rankOfRole(key, roles));
    open[slot] = roleMeetsSlot({ roleKey: signer.key, rank: signer.rank, listed, floor });
  }
  return open;
}

export async function recordContractSignature(q: Query, shopId: string, reviewId: number, slot: ReviewSlot, userId: string): Promise<void> {
  const existing = (await reviewSignatures(q, reviewId)).filter((item) => !item.voided);
  const pair = slot === "sig1" ? "sig2" : slot === "sig2" ? "sig1" : null;
  if (pair && existing.some((item) => item.slot === pair && item.userId === userId)) {
    throw new ContractReviewError("Signature 1 and Signature 2 must be different people.");
  }
  const requested = await requestedSignerIds(q, reviewId);
  const asked = slot === "sig1" || slot === "sig2" ? requested[slot] : null;
  if (asked && asked !== userId) throw new ContractReviewError("That signature was requested from someone else.");
  const allowed = await slotsViewerCanSign(q, shopId, reviewId, userId);
  if (!allowed[slot]) throw new ContractReviewError("You cannot sign that line on this contract review.");
  const signer = await signerRole(q, shopId, userId);
  if (!signer) throw new ContractReviewError("Your role is not on this shop.");
  const inserted = await q<{ id: number }>(
    `insert into contract_review_signatures (review_id, slot, user_id, role_slug, role_label, rank)
     select $1, $2, $3, $4, $5, $6
      where not exists (
        select 1 from contract_review_signatures
         where review_id = $1 and slot = $2 and voided_at is null
      )
     returning id`,
    [reviewId, slot, userId, signer.slug, signer.label, signer.rank],
  );
  if (!inserted[0]) throw new ContractReviewError("That signature is already on the review.");
  await lockIfComplete(q, shopId, reviewId);
}

/** Choose who will sign one line. The same person cannot hold both lines. */
export async function requestContractSigner(
  q: Query,
  shopId: string,
  reviewId: number,
  slot: "sig1" | "sig2",
  userId: string,
): Promise<void> {
  const who = userId.trim();
  if (!who) throw new ContractReviewError("Choose who signs.");
  const rows = await q<{ status: string; amount: number; created_by: string | null; published_by: string | null }>(
    `select c.status, c.amount, p.created_by, r.published_by
       from contract_reviews c
       join projects p on p.id = c.project_id
       join estimate_revisions r on r.id = c.revision_id
      where c.id = $1 and c.shop_id = $2`,
    [reviewId, shopId],
  );
  const review = rows[0];
  if (!review) throw new ContractReviewError("Publish a revision to open the contract review.");
  if (review.status === "locked") throw new ContractReviewError("This contract review is locked.");
  if (review.status !== "open") throw new ContractReviewError("This contract review is closed.");
  const taken = (await reviewSignatures(q, reviewId)).filter((item) => !item.voided);
  if (taken.some((item) => item.slot === slot)) throw new ContractReviewError("That signature is already on the review.");
  const requested = await requestedSignerIds(q, reviewId);
  const pair = slot === "sig1" ? "sig2" : "sig1";
  const pairUser = taken.find((item) => item.slot === pair)?.userId || requested[pair];
  if (pairUser && pairUser === who) throw new ContractReviewError("Signature 1 and Signature 2 must be different people.");
  const tiers = await shopTiers(q, shopId);
  const tier = tierForAmount(tiers, Number(review.amount) || 0);
  const hold = signatureHold(tier);
  if (!hold.slots.includes(slot)) throw new ContractReviewError("That signature is not required.");
  const roles = await shopRoleRanks(q, shopId);
  const listed = slot === "sig1" ? (tier?.sig1Roles ?? []) : (tier?.sig2Roles ?? []);
  const floor = slotRankFloor(listed, (key) => rankOfRole(key, roles));
  const people = await shopSignerPeople(q, shopId);
  const allowed = eligibleSigners({
    people,
    listed,
    floor,
    authors: [review.created_by, review.published_by],
    exceptUserId: pairUser,
  });
  if (!allowed.some((person) => person.userId === who)) throw new ContractReviewError("That person cannot sign that line.");
  const saved = slot === "sig1"
    ? await q<{ id: number }>(
        `update contract_reviews set sig1_user_id = $2, updated_at = now()
          where id = $1 and shop_id = $3 and status = 'open'
          returning id`,
        [reviewId, who, shopId],
      )
    : await q<{ id: number }>(
        `update contract_reviews set sig2_user_id = $2, updated_at = now()
          where id = $1 and shop_id = $3 and status = 'open'
          returning id`,
        [reviewId, who, shopId],
      );
  if (!saved[0]) throw new ContractReviewError("This contract review is locked.");
}
