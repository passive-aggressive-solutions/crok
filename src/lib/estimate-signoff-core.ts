/**
 * Estimate sign-off: an estimate whose published total (grand total incl. tax, the revision's
 * baseline) falls in a dollar band needs one sign-off from someone that band lists before it can be
 * accepted into a job. Pure rules here; storage and server functions in estimate-signoff.ts.
 *
 * - Bands apply from their "from" amount (inclusive) up to the next band. Under the lowest band: none.
 * - Anyone listed on the band, or on a higher band, may sign off when they are a manager.
 *   The owner always may (fallback). An admin does not need the manager flag.
 * - Nobody signs off an estimate they wrote or published, the owner included.
 * - A decision belongs to one published revision. Re-publishing makes a new one that needs its own.
 * - A rejection locks that revision; edit the estimate and publish again.
 */
import { canApproveWithManagerFlag, MANAGER_SIGNOFF } from "./manager-flag.ts";

export type Band = { from: number; roles: string[]; people: string[] };
export type SignoffState = "none" | "pending" | "approved" | "rejected";

export const DEFAULT_BANDS: Band[] = [
  { from: 25000, roles: ["project_manager", "chief_estimator"], people: [] },
  { from: 100000, roles: ["owner", "admin"], people: [] },
];
export const MAX_BANDS = 10;

export class SignoffError extends Error {}

const cents = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

/** Compare role slugs and names loosely: "Project Manager", "project-manager", "project_manager". */
export function roleKey(s: string): string {
  return String(s ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Validate and normalize stored or submitted bands: sorted by amount, no repeats, at most 10. */
export function cleanBands(raw: unknown): Band[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<number>();
  const out: Band[] = [];
  for (const b of list) {
    if (!b || typeof b !== "object") continue;
    const from = cents((b as { from?: unknown }).from);
    if (!(from > 0) || seen.has(from)) continue;
    const strs = (v: unknown) =>
      [...new Set((Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean))].slice(0, 50);
    seen.add(from);
    out.push({ from, roles: strs((b as { roles?: unknown }).roles).map(roleKey), people: strs((b as { people?: unknown }).people) });
  }
  return out.sort((a, b) => a.from - b.from).slice(0, MAX_BANDS);
}

/** Problems that make a band list unusable for saving (empty bands nobody could sign). */
export function bandProblems(bands: Band[]): string[] {
  return bands
    .filter((b) => !b.roles.length && !b.people.length)
    .map((b) => `The band from ${money(b.from)} lists nobody. Add a role or a person.`);
}

export function money(n: number): string {
  return cents(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Index of the band a total falls in, or -1 when no sign-off is needed. */
export function bandIndex(bands: Band[], total: number): number {
  const t = cents(total);
  let idx = -1;
  bands.forEach((b, i) => {
    if (t >= b.from) idx = i;
  });
  return idx;
}

export type Signer = { userId: string; role: string; roleLabel?: string; isOwner: boolean; isManager?: boolean };

/** May this person sign off a revision in band `idx`? `authors` = who wrote and who published it. */
export function signoffRule(bands: Band[], idx: number, who: Signer, authors: (string | null | undefined)[]): { ok: boolean; reason: string } {
  if (idx < 0) return { ok: false, reason: "This estimate does not need a sign-off." };
  if (authors.some((a) => a && a === who.userId)) {
    return { ok: false, reason: "You wrote or published this estimate, so someone else signs it off." };
  }
  if (who.isOwner || roleKey(who.role) === "owner" || roleKey(who.roleLabel ?? "") === "owner") return { ok: true, reason: "" };
  const mine = new Set([roleKey(who.role), roleKey(who.roleLabel ?? "")].filter(Boolean));
  let listed = false;
  for (let i = idx; i < bands.length; i += 1) {
    const b = bands[i];
    if (b.people.includes(who.userId) || b.roles.some((r) => mine.has(roleKey(r)))) {
      listed = true;
      if (canApproveWithManagerFlag(who)) return { ok: true, reason: "" };
    }
  }
  if (listed) return { ok: false, reason: MANAGER_SIGNOFF };
  return { ok: false, reason: `Estimates from ${money(bands[idx].from)} need a sign-off from ${describeBand(bands[idx])}.` };
}

export function describeBand(b: Band, names?: Map<string, string>): string {
  const label = (r: string) => r.split("_").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
  const parts = [...b.roles.map(label), ...b.people.map((p) => names?.get(p) || "a named person")];
  if (!parts.length) return "the owner";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
}

/** State of one revision given its band and stored decision. */
export function signoffState(idx: number, decision: string | null | undefined): SignoffState {
  if (decision === "approved") return "approved";
  if (decision === "rejected") return "rejected";
  return idx < 0 ? "none" : "pending";
}

/**
 * May a job update move an estimate to won, active, or closed?
 * Leaving "estimate" is the accept path, so it uses the same sign-off gate as accepting a revision.
 * Status changes that stay on an estimate, or that move a job that is already open, are left alone.
 */
export function statusChangeGate(
  current: string,
  next: string,
  signoff: { enabled: boolean; bands: Band[]; total: number; decision: string | null | undefined },
): { ok: boolean; reason: string } {
  if (current !== "estimate" || next === "estimate" || next === current) return { ok: true, reason: "" };
  return acceptGate(signoff.enabled, signoff.bands, signoff.total, signoff.decision);
}

/** Accept gate: may this revision be accepted into a job? */
export function acceptGate(enabled: boolean, bands: Band[], total: number, decision: string | null | undefined): { ok: boolean; reason: string } {
  if (!enabled) return { ok: true, reason: "" };
  const idx = bandIndex(bands, total);
  const s = signoffState(idx, decision);
  if (s === "none" || s === "approved") return { ok: true, reason: "" };
  if (s === "rejected") return { ok: false, reason: "This revision's sign-off was rejected. Edit the estimate and publish a new revision." };
  return { ok: false, reason: `Needs a sign-off before it can be accepted: ${money(total)} is in the ${money(bands[idx].from)} band (${describeBand(bands[idx])}).` };
}

export function cleanSignoffReason(raw: unknown): string {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 3) throw new SignoffError("Give a reason for the rejection (at least 3 characters).");
  return text.slice(0, 500);
}

/**
 * In-flight sign-off requests, counted per revision id. Starting one estimate must not mark the
 * others busy, and overlapping requests for the same id stay busy until each one settles.
 */
export function signoffBusyIds(current: ReadonlyMap<number, number>, ids: readonly number[], phase: "start" | "end"): Map<number, number> {
  const next = new Map(current);
  for (const id of ids) {
    const n = next.get(id) ?? 0;
    if (phase === "start") next.set(id, n + 1);
    else if (n <= 1) next.delete(id);
    else next.set(id, n - 1);
  }
  return next;
}

export function isSignoffRowBusy(busy: ReadonlyMap<number, number>, revisionId: number): boolean {
  return (busy.get(revisionId) ?? 0) > 0;
}
