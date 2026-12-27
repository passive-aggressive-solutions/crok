/**
 * CAD Manager and IT Manager recognition.
 * A shop may already have a custom role with this label. The seed attaches
 * Engineering admin to that row and does not invent a second slug.
 * Settings that read IT Manager land in a later change. This helper is the match.
 * The install owner keeps full access through the existing owner seat.
 */

const LEVELS = ["none", "view", "edit", "admin"] as const;
export type EngineeringAccess = (typeof LEVELS)[number];

export const CAD_MANAGER_SLUG = "cad_manager";
export const CAD_MANAGER_LABEL = "CAD Manager";

/** Engineering admin. Other modules stay unset until the shop saves them. */
export const CAD_MANAGER_DEFAULTS: Record<string, EngineeringAccess> = {
  engineering: "edit",
};

function roleKey(slugOrLabel: string): string {
  return String(slugOrLabel ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** "CAD Manager", "cad-manager", and the cad_manager slug. */
export function isCadManagerRole(slugOrLabel: string): boolean {
  return roleKey(slugOrLabel) === CAD_MANAGER_SLUG;
}

/**
 * IT Admin (`it_admin`, "IT Admin", "it-admin") plus a custom "IT Manager" label.
 * The IT role is not this seat. Vault settings treat this as IT Admin and above.
 */
export function isItManagerRole(slugOrLabel: string): boolean {
  const key = roleKey(slugOrLabel);
  return key === "it_admin" || key === "it_manager";
}

function asObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>) };
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

export function engineeringLevel(raw: unknown): EngineeringAccess | null {
  const value = asObject(raw).engineering;
  return typeof value === "string" && (LEVELS as readonly string[]).includes(value) ? (value as EngineeringAccess) : null;
}

/**
 * A new CAD Manager row with no Engineering key starts at edit.
 * None, view, edit, and admin that were saved stay as they are.
 */
export function withEngineeringAdmin(raw: unknown): { defaults: Record<string, unknown>; changed: boolean } {
  const defaults = asObject(raw);
  if (!Object.prototype.hasOwnProperty.call(defaults, "engineering")) {
    return { defaults: { ...defaults, engineering: "edit" }, changed: true };
  }
  const current = defaults.engineering;
  if (current === "none" || current === "view" || current === "edit" || current === "admin") return { defaults, changed: false };
  return { defaults: { ...defaults, engineering: "edit" }, changed: true };
}

function explicitLevel(explicit: unknown): EngineeringAccess | null {
  if (typeof explicit === "string" && (LEVELS as readonly string[]).includes(explicit)) return explicit as EngineeringAccess;
  return engineeringLevel(explicit);
}

export type DrawingActor = {
  userId: string;
  role: string;
  isOwner: boolean;
  isDeveloper?: boolean;
  /** Engineering module level. Owner, developer, and CAD Manager do not need this row. */
  access?: Record<string, string | undefined> | null;
};

/**
 * Owner, developer, and the install owner are Engineering admin.
 * A saved Engineering level wins, including on CAD Manager.
 * CAD Manager with no level stored is edit. Everyone else with no level is none.
 */
export function engineeringDeskLevel(actor: DrawingActor): EngineeringAccess {
  if (actor.isOwner || actor.isDeveloper) return "admin";
  const key = roleKey(actor.role);
  if (key === "owner" || key === "developer") return "admin";
  const raw = actor.access?.engineering;
  if (raw === "none" || raw === "view" || raw === "edit" || raw === "admin") return raw;
  if (isCadManagerRole(actor.role)) return "edit";
  return "none";
}

export function canViewDrawings(actor: DrawingActor): boolean {
  return engineeringDeskLevel(actor) !== "none";
}

export function canChangeDrawings(actor: DrawingActor): boolean {
  const level = engineeringDeskLevel(actor);
  return level === "edit" || level === "admin";
}

/**
 * Import and vault structure. Engineering admin, CAD Manager, and the software owner.
 * IT admin is not enough. The install owner is Engineering admin.
 */
export function canImportDrawings(actor: DrawingActor): boolean {
  return canIssueDrawings(actor);
}

/** Approve and issue. Engineering admin, including CAD Manager when that level is admin. */
export function canIssueDrawings(actor: DrawingActor): boolean {
  return engineeringDeskLevel(actor) === "admin";
}

/**
 * Vault settings. IT Admin, a custom IT Manager label, Owner, the install owner, and Engineering admin.
 * CAD Manager at the default edit level does not. A saved Engineering admin does.
 */
export function canEditVaultSettings(actor: DrawingActor): boolean {
  if (canIssueDrawings(actor) || isItManagerRole(actor.role)) return true;
  return false;
}

export type DrawingDeskControls = {
  submit: boolean;
  approve: boolean;
  issue: boolean;
  checkout: boolean;
  checkIn: boolean;
  cancelCheckout: boolean;
  forceUnlock: boolean;
};

/** A lock with no expiry stays out. A past expiry is free. */
export function drawingLockOpen(
  checkedOutBy: string | null | undefined,
  expiresAt: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!checkedOutBy) return false;
  if (expiresAt == null || expiresAt === "") return true;
  const at = new Date(expiresAt).getTime();
  if (!Number.isFinite(at)) return true;
  return at > now;
}

/**
 * Which register buttons this person sees.
 * Approve and issue stay off the author's own revision.
 * Force-unlock is for a lock someone else still holds.
 * Undo checkout is for the holder, or a vault admin releasing any open checkout.
 */
export function drawingDeskControls(input: {
  canChange: boolean;
  canIssue: boolean;
  actorUserId: string;
  revisionStatus: string | null;
  revisionAuthor: string | null;
  checkedOutBy: string | null;
  lockOpen: boolean;
}): DrawingDeskControls {
  const mine = input.lockOpen && input.checkedOutBy === input.actorUserId;
  const heldByOther = input.lockOpen && !mine;
  const own = input.revisionAuthor != null && input.revisionAuthor === input.actorUserId;
  return {
    submit: input.canChange && input.revisionStatus === "draft",
    approve: input.canIssue && input.revisionStatus === "review" && !own,
    issue: input.canIssue && input.revisionStatus === "approved" && !own,
    checkout: input.canChange && !input.lockOpen,
    checkIn: input.canChange && mine,
    cancelCheckout: (input.canChange && mine) || (input.canIssue && input.lockOpen),
    forceUnlock: input.canIssue && heldByOther,
  };
}

export function withCadManagerEngineering<T extends Record<string, string>>(
  defaults: T,
  explicit: unknown,
): T & { engineering: EngineeringAccess } {
  const kept = explicitLevel(explicit);
  if (kept) return { ...defaults, engineering: kept };
  return { ...defaults, engineering: "edit" };
}
