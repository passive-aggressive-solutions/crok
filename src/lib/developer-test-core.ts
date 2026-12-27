/**
 * Developer Test Mode. Owner and admin assign shop users as developers.
 * Testing sends a read-only copy of approval mail. It does not grant approval.
 */

/**
 * The account offered by the one-click "add developer" shortcut: the first address in
 * CROK_ADMIN_EMAIL. Empty when unset, and an empty value never matches anyone.
 */
export function developerTestShortcutEmail(): string {
  const raw = typeof process !== "undefined" ? process.env?.CROK_ADMIN_EMAIL ?? "" : "";
  return raw.split(",").map((e) => e.trim().toLowerCase()).find((e) => e.includes("@")) ?? "";
}

export const DEVELOPER_TEST_FORBIDDEN = "Only an owner or admin can change Developer Test Mode.";

export type DeveloperTester = {
  userId: string;
  name: string;
  email: string;
  testing: boolean;
};

export type ShopPersonOption = {
  userId: string;
  name: string;
  email: string;
};

export function canEditDeveloperTest(me: { isOwner?: boolean; role?: string }): boolean {
  if (me.isOwner) return true;
  const role = String(me.role ?? "").trim().toLowerCase();
  return role === "owner" || role === "admin";
}

/** No row yet: the master switch is on. */
export function masterEnabled(stored: boolean | null | undefined): boolean {
  return stored == null ? true : Boolean(stored);
}

export function isDougEmail(email: string): boolean {
  const shortcut = developerTestShortcutEmail();
  return shortcut !== "" && email.trim().toLowerCase() === shortcut;
}

/** One-click add when the owner is on this shop and not already a developer. */
export function dougOffer(
  people: readonly ShopPersonOption[],
  testers: readonly { userId: string }[],
): ShopPersonOption | null {
  const have = new Set(testers.map((row) => row.userId));
  return people.find((person) => !have.has(person.userId) && isDougEmail(person.email)) ?? null;
}

export type TesterCopy = { userId: string; email: string };

/**
 * Who receives the parallel copy. The master switch off sends none.
 * A tester who is also the real approver still gets the copy; the original is separate.
 */
export function testerCopyRecipients(input: {
  masterOn: boolean;
  testers: readonly { userId: string; testing: boolean; email: string }[];
}): TesterCopy[] {
  if (!input.masterOn) return [];
  const seen = new Set<string>();
  const out: TesterCopy[] = [];
  for (const row of input.testers) {
    const email = row.email.trim();
    if (!row.testing || !row.userId || !email.includes("@")) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ userId: row.userId, email });
  }
  return out;
}

/** A test copy never approves. The real queue still uses the normal rule. */
export function copyCanApprove(): false {
  return false;
}

export function developerTestSentences(action: "master" | "add" | "remove" | "testing", name: string, on: boolean): string {
  if (action === "master") return on ? "{who} turned Developer Test Mode on." : "{who} turned Developer Test Mode off.";
  if (action === "add") return `{who} added ${name} as a developer.`;
  if (action === "remove") return `{who} removed ${name} from developers.`;
  return on ? `{who} turned Testing on for ${name}.` : `{who} turned Testing off for ${name}.`;
}
