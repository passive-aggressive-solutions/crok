/**
 * People roster find: search, filters, and sort as a pure function.
 * The screen remembers one copy per signed-in user. Nothing here talks to the server.
 */

export const ROSTER_SEARCH_MS = 200;

export type RosterSignIn = "login" | "none" | "pending";

export type RosterModuleMin = "view" | "edit" | "admin";

export type RosterSort = "name" | "role" | "status";

export type RosterPrefs = {
  query: string;
  role: string;
  status: "active" | "inactive" | "all";
  /** "none" is Owner / admin (no named manager). */
  manager: "any" | "none" | number;
  isManager: "any" | "yes" | "no";
  signIn: "any" | RosterSignIn;
  developer: "any" | "on";
  moduleId: string;
  moduleMin: RosterModuleMin;
  sort: RosterSort;
};

export const DEFAULT_ROSTER_PREFS: RosterPrefs = {
  query: "",
  role: "",
  status: "active",
  manager: "any",
  isManager: "any",
  signIn: "any",
  developer: "any",
  moduleId: "",
  moduleMin: "edit",
  sort: "name",
};

export type RosterFindPerson = {
  id: number;
  name: string;
  email: string;
  role: string;
  active: boolean;
  isManager: boolean;
  /** Developer flag, separate from the developer membership. */
  developer: boolean;
  userId: string | null;
  /** True after a set-password invite was sent and they still have no sign-in. */
  invitePending: boolean;
  managerId: number | null;
  /** False while the manager list is still loading. The manager filter waits. */
  managerKnown: boolean;
  access: Record<string, string>;
};

const ACCESS_RANK: Record<string, number> = { none: 0, view: 1, edit: 2, admin: 3 };

const STATUS = new Set(["active", "inactive", "all"]);
const SIGN = new Set(["any", "login", "none", "pending"]);
const SORT = new Set(["name", "role", "status"]);
const MINS = new Set(["view", "edit", "admin"]);
const YESNO = new Set(["any", "yes", "no"]);

/** edit+ is edit or admin. Unknown levels count as none. */
export function accessAtLeast(level: string | undefined, min: RosterModuleMin): boolean {
  return (ACCESS_RANK[level ?? "none"] ?? 0) >= ACCESS_RANK[min];
}

export function rosterSignIn(
  person: Pick<RosterFindPerson, "userId" | "invitePending">,
): RosterSignIn {
  if (typeof person.userId === "string" && person.userId.trim()) return "login";
  return person.invitePending ? "pending" : "none";
}

export function rosterQueryMatch(name: string, email: string, query: string): boolean {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = `${name} ${email}`.toLocaleLowerCase();
  return tokens.every((token) => hay.includes(token));
}

export function rosterCountText(shown: number, total: number): string {
  return `${shown} of ${total} people`;
}

export function rosterPrefsDirty(prefs: RosterPrefs): boolean {
  return !rosterPrefsEqual(prefs, DEFAULT_ROSTER_PREFS);
}

export function rosterPrefsEqual(a: RosterPrefs, b: RosterPrefs): boolean {
  return (
    a.query === b.query &&
    a.role === b.role &&
    a.status === b.status &&
    a.manager === b.manager &&
    a.isManager === b.isManager &&
    a.signIn === b.signIn &&
    a.developer === b.developer &&
    a.moduleId === b.moduleId &&
    a.moduleMin === b.moduleMin &&
    a.sort === b.sort
  );
}

export function rosterStorageKey(userId: string): string {
  const safe = userId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 80);
  return `crok.roster.${safe || "user"}`;
}

type Stored = Partial<RosterPrefs> & { pending?: unknown };

export function serializeRosterPrefs(prefs: RosterPrefs, pending: readonly number[]): string {
  return JSON.stringify({ ...prefs, pending: uniqueIds(pending) });
}

/** Drop invites once the person has a sign-in, or once they leave the roster. */
export function reconcilePendingInvites(
  ids: readonly number[],
  people: readonly { id: number; userId: string | null }[],
): number[] {
  const open = new Set(
    people.filter((p) => !(typeof p.userId === "string" && p.userId.trim())).map((p) => p.id),
  );
  const next = uniqueIds(ids).filter((id) => open.has(id));
  return next.length === ids.length && next.every((id, i) => id === ids[i])
    ? (ids as number[])
    : next;
}

function uniqueIds(ids: readonly number[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 500) break;
  }
  return out;
}

export function parseRosterPrefs(raw: string | null): { prefs: RosterPrefs; pending: number[] } {
  const empty = { prefs: { ...DEFAULT_ROSTER_PREFS }, pending: [] as number[] };
  if (!raw) return empty;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return empty;
  const row = data as Stored;
  const manager = parseManager(row.manager);
  const moduleMin = MINS.has(String(row.moduleMin)) ? (row.moduleMin as RosterModuleMin) : "edit";
  const prefs: RosterPrefs = {
    query: typeof row.query === "string" ? row.query.slice(0, 200) : "",
    role: typeof row.role === "string" ? row.role.slice(0, 80) : "",
    status: STATUS.has(String(row.status)) ? (row.status as RosterPrefs["status"]) : "active",
    manager,
    isManager: YESNO.has(String(row.isManager))
      ? (row.isManager as RosterPrefs["isManager"])
      : "any",
    signIn: SIGN.has(String(row.signIn)) ? (row.signIn as RosterPrefs["signIn"]) : "any",
    developer: row.developer === "on" ? "on" : "any",
    moduleId: typeof row.moduleId === "string" ? row.moduleId.slice(0, 40) : "",
    moduleMin,
    sort: SORT.has(String(row.sort)) ? (row.sort as RosterSort) : "name",
  };
  const pending = Array.isArray(row.pending)
    ? uniqueIds(row.pending.filter((id) => typeof id === "number"))
    : [];
  return { prefs, pending };
}

function parseManager(value: unknown): RosterPrefs["manager"] {
  if (value === "none") return "none";
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  return "any";
}

export function rosterFind<T extends RosterFindPerson>(
  people: readonly T[],
  prefs: RosterPrefs,
  roleLabel: (role: string) => string = (role) => role,
): T[] {
  const matched = people.filter((person) => personMatches(person, prefs));
  return sortRoster(matched, prefs.sort, roleLabel);
}

function personMatches(person: RosterFindPerson, prefs: RosterPrefs): boolean {
  if (!rosterQueryMatch(person.name, person.email, prefs.query)) return false;
  if (prefs.role && person.role !== prefs.role) return false;
  if (prefs.status === "active" && !person.active) return false;
  if (prefs.status === "inactive" && person.active) return false;
  if (prefs.manager !== "any" && person.managerKnown) {
    if (prefs.manager === "none") {
      if (person.managerId !== null) return false;
    } else if (person.managerId !== prefs.manager) return false;
  }
  if (prefs.isManager === "yes" && !person.isManager) return false;
  if (prefs.isManager === "no" && person.isManager) return false;
  if (prefs.signIn !== "any" && rosterSignIn(person) !== prefs.signIn) return false;
  if (prefs.developer === "on" && !person.developer) return false;
  if (prefs.moduleId && !accessAtLeast(person.access[prefs.moduleId], prefs.moduleMin))
    return false;
  return true;
}

function sortRoster<T extends RosterFindPerson>(
  people: T[],
  sort: RosterSort,
  roleLabel: (role: string) => string,
): T[] {
  const copy = [...people];
  copy.sort((a, b) => {
    if (sort === "status") {
      const byStatus = Number(b.active) - Number(a.active);
      if (byStatus) return byStatus;
    } else if (sort === "role") {
      const byRole = roleLabel(a.role).localeCompare(roleLabel(b.role), undefined, {
        sensitivity: "base",
      });
      if (byRole) return byRole;
    }
    const byName = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (byName) return byName;
    return a.id - b.id;
  });
  return copy;
}

export type MembershipGroup = { level: "admin" | "edit" | "view"; labels: string[] };

/** Same one-line summary the roster used to show in the Memberships column. */
export function membershipLine(
  access: Record<string, string>,
  cats: readonly { id: string; label: string }[],
): string {
  const bits = cats
    .filter((m) => (access[m.id] ?? "none") !== "none")
    .map((m) => `${m.label} ${access[m.id]}`);
  return bits.length ? bits.join(" · ") : "No live modules";
}

export function membershipCount(
  access: Record<string, string>,
  cats: readonly { id: string; label: string }[],
): number {
  return cats.filter((m) => (access[m.id] ?? "none") !== "none").length;
}

/** Live modules grouped by level so the person dialog can show them without a long line. */
export function groupMemberships(
  access: Record<string, string>,
  cats: readonly { id: string; label: string }[],
): MembershipGroup[] {
  const order = ["admin", "edit", "view"] as const;
  const groups: MembershipGroup[] = [];
  for (const level of order) {
    const labels = cats.filter((m) => (access[m.id] ?? "none") === level).map((m) => m.label);
    if (labels.length) groups.push({ level, labels });
  }
  return groups;
}

const SLASH_BLOCK = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** True when "/" should move focus to the roster search. */
export function rosterSlashFocus(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  targetTag?: string;
  editable?: boolean;
  dialogOpen?: boolean;
}): boolean {
  if (event.dialogOpen) return false;
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return false;
  const tag = (event.targetTag ?? "").toUpperCase();
  if (SLASH_BLOCK.has(tag) || event.editable) return false;
  return true;
}
