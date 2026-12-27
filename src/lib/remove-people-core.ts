/**
 * Pure rules for Diagnostics → Authenticated Users > Remove people (owner only). Tests import this directly.
 * MFA state comes from shop_mfa:
 *   FULL          shop_mfa.enabled = true (a code was confirmed). Always kept.
 *   half          a shop_mfa row exists but enabled = false (enrolled, never verified).
 *   never started no shop_mfa row.
 */
export type MfaState = "FULL" | "half" | "never started";

export const DEFAULT_REMOVE_DOMAIN = "example.com";

/** Columns that tie a record to a person. user-id columns hold "user".id; employee_id holds employees.id. */
export const USER_LINK_COLUMNS = ["user_id", "userId", "created_by", "updated_by", "owner_user_id"] as const;
export const EMPLOYEE_LINK_COLUMNS = ["employee_id", "owner_employee_id"] as const;
/** Tables cleared by the removal (or the person's own rows); not counted as "linked records". */
export const CLEARED_TABLES = [
  "shop_mfa",
  "shop_mfa_ok",
  "shop_mfa_method",
  "shop_mfa_passkey",
  "shop_mfa_challenge",
  "shop_mfa_step",
  "shop_mfa_hold",
  "shop_mfa_offer",
  "session",
  "account",
  "employees",
  "employee_access",
] as const;

export function mfaState(enabled: boolean | null | undefined): MfaState {
  if (enabled === true) return "FULL";
  if (enabled === false) return "half";
  return "never started";
}

/** "@Example.com " -> "example.com". Throws on anything that is not a plain domain. */
export function normalizeDomain(raw: string | null | undefined): string {
  const d = String(raw ?? "").trim().toLowerCase().replace(/^@+/, "");
  const domain = d || DEFAULT_REMOVE_DOMAIN;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new Error("Type a domain like example.com.");
  return domain;
}

/** Exact domain match only: "x@example.com" yes, "x@notexample.com" or "x@example.com.evil" no. */
export function emailInDomain(email: string | null | undefined, domain: string): boolean {
  const e = String(email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  return at > 0 && e.slice(at + 1) === domain;
}

export type RemoveCandidate = {
  /** "u:<user id>" for a login, "e:<employee id>" for an employee row that never signed in. */
  key: string;
  userId: string | null;
  employeeIds: number[];
  email: string;
  name: string;
  role: string;
  active: boolean;
  mfa: MfaState;
  /** Linked records by "table.column", only non-zero counts. */
  links: Record<string, number>;
  /** False for FULL MFA and for owner emails: these are kept and can't be selected. */
  selectable: boolean;
  keepReason: string | null;
  /**
   * C1: false when this login came in without an invite (and not via Google/X), so it can't
   * finish MFA setup until an Owner/Admin sends an invite. Undefined when there is no login.
   */
  mayFinishMfa?: boolean;
};

export function keepReason(mfa: MfaState, isOwner: boolean): string | null {
  if (isOwner) return "Owner: always kept.";
  if (mfa === "FULL") return "Fully passed MFA: kept.";
  return null;
}

export type UserRow = { id: string; email: string; name: string; enabled: boolean | null };
export type EmployeeRow = { id: number; user_id: string | null; email: string; name: string; role: string; active: boolean };

/** Join logins and employee rows for one domain into the dry-run list (links filled in later). */
export function buildCandidates(
  domain: string,
  users: UserRow[],
  employees: EmployeeRow[],
  isOwner: (email: string) => boolean,
): RemoveCandidate[] {
  const out: RemoveCandidate[] = [];
  const used = new Set<number>();
  for (const u of users) {
    if (!emailInDomain(u.email, domain)) continue;
    const mine = employees.filter(
      (e) => e.user_id === u.id || (!e.user_id && e.email.trim().toLowerCase() === u.email.trim().toLowerCase()),
    );
    mine.forEach((e) => used.add(e.id));
    const mfa = mfaState(u.enabled);
    const reason = keepReason(mfa, isOwner(u.email));
    out.push({
      key: `u:${u.id}`,
      userId: u.id,
      employeeIds: mine.map((e) => e.id),
      email: u.email,
      name: u.name || mine[0]?.name || "",
      role: [...new Set(mine.map((e) => e.role))].join(", ") || "(no employee row)",
      active: mine.some((e) => e.active),
      mfa,
      links: {},
      selectable: reason === null,
      keepReason: reason,
    });
  }
  for (const e of employees) {
    if (used.has(e.id) || e.user_id || !emailInDomain(e.email, domain)) continue;
    const reason = keepReason("never started", isOwner(e.email));
    out.push({
      key: `e:${e.id}`,
      userId: null,
      employeeIds: [e.id],
      email: e.email,
      name: e.name,
      role: e.role,
      active: e.active,
      mfa: "never started",
      links: {},
      selectable: reason === null,
      keepReason: reason,
    });
  }
  return out.sort((a, b) => a.email.localeCompare(b.email));
}

/** Server-side check of the owner's pick: every key must be in the fresh dry run and selectable. */
export function pickRemovals(candidates: RemoveCandidate[], keys: string[]): RemoveCandidate[] {
  const byKey = new Map(candidates.map((c) => [c.key, c]));
  const picked: RemoveCandidate[] = [];
  for (const k of new Set(keys)) {
    const c = byKey.get(k);
    if (!c) throw new Error("The list changed. Run the dry run again.");
    if (!c.selectable) throw new Error(`${c.email} is kept (${c.keepReason}) and can't be removed.`);
    picked.push(c);
  }
  if (!picked.length) throw new Error("Pick at least one person.");
  return picked;
}

/** One plain sentence for the Log. */
export function removalSentence(c: RemoveCandidate): string {
  return `{who} removed ${c.email} (${c.role}, MFA ${c.mfa}): sign-in and authenticator cleared, employee set inactive. Records kept.`;
}
