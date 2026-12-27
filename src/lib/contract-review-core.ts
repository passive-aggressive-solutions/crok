/**
 * Contract review tiers, ranks, and the accept gate. Storage is contract-review-store.ts.
 *
 * A tier applies up to its ceiling. Inclusive keeps that amount in the tier.
 * $50,000 and $250,000 are not inclusive, so they fall in the next tier.
 * $1,000,000, $2,000,000, and $4,500,000 are inclusive.
 * A null ceiling is the open tier above every amount. Signature lists are role keys.
 * An empty list means that signature is not required.
 *
 * Accept uses this gate. A tier that lists a signature or parent-company approval
 * stays blocked until that slot is captured. The person who wrote or published
 * the estimate cannot sign. Signature 1 and Signature 2 are different people.
 */

export class ContractReviewError extends Error {}

export const MAX_TIERS = 10;
export const MAX_RANK = 1000;

export type Tier = {
  sortOrder: number;
  ceiling: number | null;
  inclusive: boolean;
  sig1Roles: string[];
  sig2Roles: string[];
  external: boolean;
};

/** Higher number outranks. Unlisted roles stay unranked. */
export const DEFAULT_ROLE_RANK: Record<string, number> = {
  owner: 100,
  admin: 100,
  president: 80,
  business_manager: 60,
  director_of_operations: 60,
  chief_estimator: 40,
  engineering_supervisor: 40,
  branch_manager: 40,
  estimator: 20,
};

const ROLE_ALIAS: Record<string, string> = {
  dir_of_operations: "director_of_operations",
};

const SIG1_LEAD = ["chief_estimator", "engineering_supervisor", "branch_manager"];
const SIG_OFFICE = ["business_manager", "chief_estimator", "director_of_operations"];

export const SEEDED_TIERS: Tier[] = [
  { sortOrder: 1, ceiling: 50000, inclusive: false, sig1Roles: [], sig2Roles: [], external: false },
  { sortOrder: 2, ceiling: 250000, inclusive: false, sig1Roles: [...SIG1_LEAD], sig2Roles: [], external: false },
  { sortOrder: 3, ceiling: 1000000, inclusive: true, sig1Roles: [...SIG1_LEAD], sig2Roles: [...SIG_OFFICE], external: false },
  { sortOrder: 4, ceiling: 2000000, inclusive: true, sig1Roles: [...SIG_OFFICE], sig2Roles: ["president"], external: false },
  { sortOrder: 5, ceiling: 4500000, inclusive: true, sig1Roles: ["president"], sig2Roles: [], external: false },
  { sortOrder: 6, ceiling: null, inclusive: false, sig1Roles: [], sig2Roles: [], external: true },
];

/** Slug or label, folded the same way as the rank backfill. */
export function contractRoleKey(value: string): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s.\-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

export function canonicalRoleKey(value: string): string {
  const key = contractRoleKey(value);
  return ROLE_ALIAS[key] ?? key;
}

/**
 * Key stored on a tier for this role. A known title wins over a custom slug,
 * so "Engineering Supervisor" stays engineering_supervisor.
 */
export function roleListKey(slug: string, label: string): string {
  const fromLabel = canonicalRoleKey(label);
  const fromSlug = canonicalRoleKey(slug);
  if (DEFAULT_ROLE_RANK[fromLabel] != null) return fromLabel;
  if (DEFAULT_ROLE_RANK[fromSlug] != null) return fromSlug;
  return fromSlug || fromLabel;
}

export function roleMatchesKey(slug: string, label: string, key: string): boolean {
  const want = canonicalRoleKey(key);
  if (!want) return false;
  return canonicalRoleKey(slug) === want || canonicalRoleKey(label) === want || roleListKey(slug, label) === want;
}

/** Rank for an existing role. Null when the slug and the label are both unlisted. */
export function defaultRankFor(slug: string, label: string): number | null {
  const keys = [canonicalRoleKey(slug), canonicalRoleKey(label)].filter(Boolean);
  let best: number | null = null;
  for (const key of keys) {
    const rank = DEFAULT_ROLE_RANK[key];
    if (rank != null && (best == null || rank > best)) best = rank;
  }
  return best;
}

function dollars(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

function cents(value: number): number {
  return Math.round(value * 100);
}

function roleKeys(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [];
  const out: string[] = [];
  for (const item of list) {
    const key = canonicalRoleKey(String(item ?? ""));
    if (!key || out.includes(key)) continue;
    out.push(key);
    if (out.length >= 20) break;
  }
  return out;
}

/** Normalize a submitted tier list. Sort by ceiling. The open tier is last. */
export function cleanTiers(raw: unknown): Tier[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Tier[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as { ceiling?: unknown; inclusive?: unknown; sig1Roles?: unknown; sig2Roles?: unknown; external?: unknown };
    const ceiling = dollars(row.ceiling);
    const open = ceiling == null;
    out.push({
      sortOrder: out.length + 1,
      ceiling: open ? null : ceiling,
      inclusive: open ? false : Boolean(row.inclusive),
      sig1Roles: roleKeys(row.sig1Roles),
      sig2Roles: roleKeys(row.sig2Roles),
      external: Boolean(row.external),
    });
  }
  out.sort((a, b) => {
    if (a.ceiling == null && b.ceiling == null) return 0;
    if (a.ceiling == null) return 1;
    if (b.ceiling == null) return -1;
    return a.ceiling - b.ceiling;
  });
  return out.slice(0, MAX_TIERS).map((tier, i) => ({ ...tier, sortOrder: i + 1 }));
}

export function tierProblems(tiers: Tier[]): string[] {
  const problems: string[] = [];
  if (!tiers.length) problems.push("Add at least one tier.");
  if (tiers.length > MAX_TIERS) problems.push("At most 10 tiers.");
  const open = tiers.filter((tier) => tier.ceiling == null);
  if (open.length > 1) problems.push("Only one tier can have no upper amount.");
  const seen = new Set<number>();
  let previous: number | null = null;
  for (const tier of tiers) {
    if (tier.ceiling == null) continue;
    if (!(tier.ceiling > 0)) problems.push("Each tier amount has to be above zero.");
    if (seen.has(cents(tier.ceiling))) problems.push("Two tiers cannot share the same amount.");
    seen.add(cents(tier.ceiling));
    if (previous != null && cents(tier.ceiling) <= previous) problems.push("Tier amounts have to increase.");
    previous = cents(tier.ceiling);
  }
  return [...new Set(problems)];
}

/** The first tier whose ceiling holds this amount, or null when none does. */
export function tierForAmount(tiers: readonly Tier[], amount: number): Tier | null {
  const ordered = cleanTiers(tiers);
  const value = cents(Number(amount) || 0);
  if (value < 0) return null;
  for (const tier of ordered) {
    if (tier.ceiling == null) return tier;
    const cap = cents(tier.ceiling);
    if (tier.inclusive ? value <= cap : value < cap) return tier;
  }
  return null;
}

export const REVIEW_ROWS = [
  { key: "estimating", label: "Estimating resources" },
  { key: "eng_inhouse", label: "Engineering in-house resources" },
  { key: "eng_onsite", label: "Engineering onsite resources" },
  { key: "dates", label: "Scheduled dates" },
  // Keys stay shop and shop_schedule, and the date column stays shop_est_on, so a review already stored still reads.
  { key: "shop", label: "Manufacturing resources" },
  { key: "shop_schedule", label: "Manufacturing schedule" },
  { key: "credit", label: "New customer credit approved" },
] as const;

export type ReviewKey = (typeof REVIEW_ROWS)[number]["key"];
export const REVIEW_CHOICES = ["as_is", "with_changes", "not_feasible", "na"] as const;
export type ReviewChoice = (typeof REVIEW_CHOICES)[number];
export type ReviewAnswer = { choice: ReviewChoice | null; comment: string };
export type ReviewAnswers = Partial<Record<ReviewKey, ReviewAnswer>>;

export const CHOICE_LABEL: Record<ReviewChoice, string> = {
  as_is: "Feasible as is",
  with_changes: "Feasible with changes",
  not_feasible: "Not feasible",
  na: "N/A",
};

export type ReviewSlot = "sig1" | "sig2" | "external";

/** Filed copy of a completed review. One attachment on the estimate, then the job folder. */
export const CONTRACT_REVIEW_PDF_NAME = "Contract Review Form.pdf";

export const CONTRACT_REVIEW_FOLDER = "Contract Review Form";

export type ReviewSignature = {
  slot: ReviewSlot;
  userId: string;
  voided: boolean;
};

const HOUR_LINE = {
  qty: 0,
  engHours: 0,
  engOtHours: 0,
  suDbHours: 0,
  suDbOtHours: 0,
  shopHours: 0,
  shopWireHours: 0,
};

export type ReviewHourLine = Partial<typeof HOUR_LINE> & { sbHours?: number; sbOtHours?: number };

/** Two decimal places, so a stored double does not paint as 678.6674999999998. */
export function roundReviewHours(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundHours(value: number): number {
  return roundReviewHours(value);
}

/** At most two decimal places. Whole numbers and tenths stay short. */
export function formatReviewHours(value: number): string {
  return roundReviewHours(value).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

/** A note box starts open when a note is already there, or when the answer needs one. */
export function reviewNoteOpen(comment: string, choice: ReviewChoice | null, opened: boolean): boolean {
  return opened || comment.trim().length > 0 || choice === "with_changes";
}

/**
 * In-house engineering is EN plus EN OT. Onsite engineering is SU/DB plus SU/DB OT.
 * Shop is SH plus shop wire. Standby hours are not included.
 * The sum is exact. Display rounding happens in reviewHours.
 */
export function exactReviewHours(lines: readonly ReviewHourLine[]): { engInhouse: number; engOnsite: number; shop: number } {
  let eng = 0;
  let field = 0;
  let shop = 0;
  for (const line of lines) {
    const qty = Number(line.qty);
    if (!Number.isFinite(qty)) continue;
    eng += qty * ((Number(line.engHours) || 0) + (Number(line.engOtHours) || 0));
    field += qty * ((Number(line.suDbHours) || 0) + (Number(line.suDbOtHours) || 0));
    shop += qty * ((Number(line.shopHours) || 0) + (Number(line.shopWireHours) || 0));
  }
  return { engInhouse: eng, engOnsite: field, shop };
}

/** Same hours as exactReviewHours, rounded for a badge. */
export function reviewHours(lines: readonly ReviewHourLine[]): { engInhouse: number; engOnsite: number; shop: number } {
  const exact = exactReviewHours(lines);
  return {
    engInhouse: roundHours(exact.engInhouse),
    engOnsite: roundHours(exact.engOnsite),
    shop: roundHours(exact.shop),
  };
}

export function considerationsOptional(tier: Tier | null): boolean {
  if (!tier) return false;
  return tier.sig1Roles.length === 0 && tier.sig2Roles.length === 0 && !tier.external;
}

/** The person who wrote or published the estimate may open the review. They cannot sign it. */
export function maySignReview(userId: string, authors: readonly (string | null | undefined)[]): boolean {
  const who = userId.trim();
  if (!who) return false;
  return !authors.some((id) => id && id === who);
}

export function signatureHold(tier: Tier | null): { slots: ReviewSlot[] } {
  const slots: ReviewSlot[] = [];
  if (tier?.sig1Roles.length) slots.push("sig1");
  if (tier?.sig2Roles.length) slots.push("sig2");
  if (tier?.external) slots.push("external");
  return { slots };
}

/** Lowest rank among the roles named on a slot. Unranked names do not set it. */
export function slotRankFloor(listed: readonly string[], rankOf: (key: string) => number | null): number | null {
  let floor: number | null = null;
  for (const key of listed) {
    const rank = rankOf(canonicalRoleKey(key));
    if (rank == null) continue;
    if (floor == null || rank < floor) floor = rank;
  }
  return floor;
}

/** Exact role match, or a rank at or above the slot's lowest ranked role. */
export function roleMeetsSlot(input: { roleKey: string; rank: number | null; listed: readonly string[]; floor: number | null }): boolean {
  const key = canonicalRoleKey(input.roleKey);
  if (input.listed.some((role) => canonicalRoleKey(role) === key)) return true;
  if (input.rank == null || input.floor == null) return false;
  return input.rank >= input.floor;
}

/**
 * An active shop person who may be offered a signature.
 * Shop roles use hyphen slugs (business-manager). Tiers use underscores
 * (business_manager). roleListKey folds both before the compare.
 */
export type SignerPerson = {
  userId: string;
  name: string;
  roleSlug: string;
  roleLabel: string;
  rank: number | null;
  active: boolean;
};

export type ReviewSignerChoice = {
  userId: string;
  name: string;
  roleLabel: string;
};

export function signerRank(person: Pick<SignerPerson, "roleSlug" | "roleLabel" | "rank">): number | null {
  if (person.rank != null && Number.isFinite(Number(person.rank))) return Number(person.rank);
  return defaultRankFor(person.roleSlug, person.roleLabel);
}

export function signerChoice(person: SignerPerson): ReviewSignerChoice {
  const name = person.name.trim() || person.roleLabel.trim() || person.roleSlug;
  return { userId: person.userId, name, roleLabel: person.roleLabel.trim() || person.roleSlug };
}

/** Active people, other than the authors and the other slot, whose role meets this line. */
export function eligibleSigners(input: {
  people: readonly SignerPerson[];
  listed: readonly string[];
  floor: number | null;
  authors: readonly (string | null | undefined)[];
  exceptUserId?: string | null;
}): SignerPerson[] {
  const skip = (input.exceptUserId ?? "").trim();
  const out: SignerPerson[] = [];
  for (const person of input.people) {
    const userId = person.userId.trim();
    if (!userId || person.active === false) continue;
    if (skip && userId === skip) continue;
    if (!maySignReview(userId, input.authors)) continue;
    const key = roleListKey(person.roleSlug, person.roleLabel);
    if (!roleMeetsSlot({ roleKey: key, rank: signerRank(person), listed: input.listed, floor: input.floor })) continue;
    if (out.some((row) => row.userId === userId)) continue;
    out.push({ ...person, userId });
  }
  return out;
}

/**
 * Who to tell when a revision is published. This is the contract-review tier,
 * not the older estimate dollar bands. An empty tier list means nobody.
 */
export function contractTierRecipients(input: {
  tiers: readonly Tier[];
  amount: number;
  people: readonly SignerPerson[];
  authors: readonly (string | null | undefined)[];
  rankOf: (key: string) => number | null;
}): string[] {
  const tier = tierForAmount(input.tiers, input.amount);
  const hold = signatureHold(tier);
  if (!hold.slots.length) return [];
  const ids: string[] = [];
  for (const slot of hold.slots) {
    const listed = slot === "sig1" ? (tier?.sig1Roles ?? []) : slot === "sig2" ? (tier?.sig2Roles ?? []) : ["president"];
    const floor = slot === "external" ? input.rankOf("president") : slotRankFloor(listed, input.rankOf);
    for (const person of eligibleSigners({ people: input.people, listed, floor, authors: input.authors })) {
      if (!ids.includes(person.userId)) ids.push(person.userId);
    }
  }
  return ids;
}

export function signatureScope(reviewId: number, slot: ReviewSlot): string {
  return `${reviewId}:${slot}`;
}

function isChoice(value: unknown): value is ReviewChoice {
  return REVIEW_CHOICES.includes(value as ReviewChoice);
}

export function cleanAnswers(raw: unknown): ReviewAnswers {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: ReviewAnswers = {};
  for (const row of REVIEW_ROWS) {
    const item = source[row.key];
    if (!item || typeof item !== "object") continue;
    const choice = (item as { choice?: unknown }).choice;
    const comment = String((item as { comment?: unknown }).comment ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    out[row.key] = { choice: isChoice(choice) ? choice : null, comment };
  }
  return out;
}

export type ReviewGateInput = {
  required: boolean;
  amount: number;
  tiers: readonly Tier[];
  answers: ReviewAnswers;
  legacy: "approved" | "rejected" | null;
  legacyReason?: string;
  hasReview: boolean;
  signatures?: readonly ReviewSignature[];
};

export type ReviewGate = {
  ok: boolean;
  reason: string;
  signatureNote: string;
  slots: ReviewSlot[];
};

function activeSignature(list: readonly ReviewSignature[] | undefined, slot: ReviewSlot): ReviewSignature | undefined {
  return (list ?? []).find((row) => row.slot === slot && !row.voided);
}

/**
 * May this published revision be accepted?
 * Not feasible is the rejection. Under a tier with no signatures, blank considerations are allowed.
 * Every signature or parent-company approval the tier lists must be captured.
 */
export function reviewAcceptGate(input: ReviewGateInput): ReviewGate {
  const tier = tierForAmount(input.tiers, input.amount);
  const hold = signatureHold(tier);
  const open = { signatureNote: "", slots: hold.slots };
  if (!input.required) return { ok: true, reason: "", signatureNote: "", slots: [] };
  if (!input.hasReview) {
    if (input.legacy === "approved") return { ok: true, reason: "", signatureNote: "", slots: [] };
    if (input.legacy === "rejected") {
      const reason = input.legacyReason?.trim();
      return {
        ok: false,
        reason: reason || "This revision's sign-off was rejected. Publish a new revision.",
        signatureNote: "",
        slots: [],
      };
    }
    return { ok: false, reason: "This revision has no contract review.", signatureNote: "", slots: [] };
  }
  for (const row of REVIEW_ROWS) {
    if (input.answers[row.key]?.choice === "not_feasible") {
      return { ok: false, reason: `${row.label} is not feasible. Change that answer before accepting.`, ...open };
    }
  }
  const rows = considerationsOptional(tier) ? [] : REVIEW_ROWS;
  for (const row of rows) {
    const answer = input.answers[row.key];
    if (!answer?.choice) return { ok: false, reason: "Answer every consideration on the contract review.", ...open };
  }
  for (const row of REVIEW_ROWS) {
    const answer = input.answers[row.key];
    if (answer?.choice === "with_changes" && !answer.comment.trim()) {
      return { ok: false, reason: `Say what has to change for ${row.label}.`, ...open };
    }
  }
  const sig1 = activeSignature(input.signatures, "sig1");
  const sig2 = activeSignature(input.signatures, "sig2");
  if (sig1 && sig2 && sig1.userId === sig2.userId) {
    return { ok: false, reason: "Signature 1 and Signature 2 must be different people.", ...open };
  }
  for (const slot of hold.slots) {
    const found = slot === "sig1" ? sig1 : slot === "sig2" ? sig2 : activeSignature(input.signatures, "external");
    if (!found) {
      const label = slot === "external" ? "Parent company approval" : slot === "sig1" ? "Signature 1" : "Signature 2";
      return { ok: false, reason: `${label} is still required.`, ...open };
    }
  }
  return { ok: true, reason: "", ...open };
}

export function cleanReviewDate(value: unknown): string | null {
  if (value == null || value === "") return null;
  const text = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ContractReviewError("Use a real date.");
  const [year, month, day] = text.split("-").map(Number);
  const stamp = new Date(Date.UTC(year, month - 1, day));
  if (stamp.getUTCFullYear() !== year || stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) {
    throw new ContractReviewError("Use a real date.");
  }
  return text;
}

export function cleanRank(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_RANK) {
    throw new ContractReviewError("A rank is a whole number from 0 to 1000, or blank.");
  }
  return n;
}
