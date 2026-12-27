/** Job cost codes: pure rules shared by the server and tests. */

export type CostCode = {
  id: number;
  fieldJobId: number;
  code: string;
  description: string;
  active: boolean;
  sortOrder: number;
  isTest: boolean;
  /** The job's built-in TBD code: always there, cannot be edited, archived or moved. */
  isDefault: boolean;
};

/** Default code on every job. Time can use it; the week cannot be submitted until it is recoded. */
export const DEFAULT_COST_CODE = "TBD";
export const DEFAULT_COST_DESCRIPTION = "Unassigned – recode before submitting";

/** Real codes in their order, the default pinned last. */
export function orderCostCodes<T extends Pick<CostCode, "sortOrder" | "isDefault" | "id">>(codes: T[]): T[] {
  return [...codes].sort((a, b) => Number(a.isDefault) - Number(b.isDefault) || a.sortOrder - b.sortOrder || a.id - b.id);
}

/** Entries that still need a real code before the week can be submitted. */
export function needsRecode<T extends { costCodeIsDefault?: boolean }>(rows: T[]): T[] {
  return rows.filter((r) => r.costCodeIsDefault);
}

export const COST_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,9}$/;

/** Trim and upper-case a code; throws a friendly message when it is not 1–10 letters, digits, dashes or dots. */
export function normalizeCostCode(raw: string): string {
  const code = String(raw ?? "").trim().toUpperCase();
  if (!code) throw new Error("Enter a code.");
  if (code.length > 10) throw new Error("A code is at most 10 characters.");
  if (!COST_CODE_RE.test(code)) throw new Error("Use letters, digits, dashes or dots (start with a letter or digit).");
  return code;
}

export function normalizeDescription(raw: string): string {
  const d = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (d.length > 200) throw new Error("Keep the description under 200 characters.");
  return d;
}

/** True when another code on the same job already uses this code (case-insensitive). */
export function isDuplicateCode(codes: Pick<CostCode, "id" | "code">[], code: string, selfId?: number): boolean {
  const k = code.trim().toLowerCase();
  return codes.some((c) => c.id !== selfId && c.code.toLowerCase() === k);
}

/** Search by code or description, code-prefix matches first. */
export function searchCostCodes<T extends Pick<CostCode, "code" | "description">>(codes: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return codes;
  const hits = codes.filter((c) => c.code.toLowerCase().includes(q) || c.description.toLowerCase().includes(q));
  return hits.sort((a, b) => Number(!a.code.toLowerCase().startsWith(q)) - Number(!b.code.toLowerCase().startsWith(q)));
}

/** Label used in time rows and reports. */
export function costCodeLabel(c: Pick<CostCode, "code" | "description"> | null | undefined): string {
  if (!c) return "";
  return c.description ? `${c.code} · ${c.description}` : c.code;
}

export type TimeCodeCheck = { ok: true; useDefault: boolean } | { ok: false; error: string };

/**
 * Rule for a new time entry on a job that has cost codes turned on.
 * - The job has real codes: a real code is required; TBD is refused.
 * - The job has no real codes: TBD is allowed only when the user picked it on purpose (`allowTbd`),
 *   and the entry stays flagged for recode before the week can be submitted.
 */
export function checkTimeCostCode(
  codes: Pick<CostCode, "id" | "active" | "isDefault">[],
  pickedId: number | null | undefined,
  allowTbd: boolean,
): TimeCodeCheck {
  const real = codes.filter((c) => c.active && !c.isDefault);
  const picked = pickedId ? codes.find((c) => c.id === pickedId) : undefined;
  if (pickedId && !picked) return { ok: false, error: "That cost code is not on this job." };
  if (picked && !picked.isDefault) return { ok: true, useDefault: false };
  if (real.length > 0) return { ok: false, error: "Pick a cost code for this job." };
  if (!allowTbd) return { ok: false, error: "This job has no cost codes. Choose TBD (flagged for recode) or add a code on the Job screen." };
  return { ok: true, useDefault: true };
}

/**
 * The cost code to keep on a time entry.
 * A job change may apply the code remembered for that job.
 * The same job firing again (the list of jobs refreshed) must not wipe a pick.
 * A blank change while the code list is still loading, or while the current id is not in the
 * list yet, is the phone picker snapping to the placeholder. Keep the person's choice.
 */
export function keepCostCode(input: {
  jobChanged: boolean;
  current: string;
  remembered: string;
  /** The new value from the cost-code picker. Null when this is a job change, not a code change. */
  picked: string | null;
  loadedIds: readonly string[];
  loading: boolean;
}): string {
  if (input.picked != null) {
    const incomplete = input.loading || (input.current !== "" && !input.loadedIds.includes(input.current));
    if (input.picked === "" && input.current !== "" && incomplete) return input.current;
    return input.picked;
  }
  if (!input.jobChanged) return input.current;
  return input.remembered;
}

/** Codes a time entry may pick: the job's real codes, or only TBD when the job has none yet. */
export function timeCodeChoices<T extends Pick<CostCode, "active" | "isDefault">>(codes: T[]): T[] {
  const active = codes.filter((c) => c.active);
  const real = active.filter((c) => !c.isDefault);
  return real.length ? real : active.filter((c) => c.isDefault);
}

/** Label for TBD when it is the only choice on a job. */
export const TBD_CHOICE_LABEL = "TBD · no codes on this job (flagged, recode before submit)";
