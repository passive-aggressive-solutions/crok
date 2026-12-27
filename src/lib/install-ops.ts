/**
 * Who may see install-wide Diagnostics (rack, deploys, disk, backups, mail test).
 * The install owner is the shop_owner email on that person's own user id.
 * An Owner or Admin of that owner's shop is included. An admin of another
 * company on the same install is not. A copied install-owner email on an
 * employee row is not the owner.
 * The Diagnostics page uses a tighter seat: the software owner (configured owner
 * email), IT admin, and developer may change it. A business owner (owner role)
 * may only look. Every other role is refused.
 * Business owner = read. Software owner = write.
 * No database import, so tests can call this directly.
 * The role slug matches `roleSlug` / `isItAdminRole` in storage-volume-jobs-core.ts.
 * This file does not import that module: the worker package copies install-ops
 * and must not pull the volume job rules with it.
 */

export const INSTALL_OPS_DENIED = "Diagnostics is for the install owner or an admin of that shop.";

/**
 * Active Owner/Admin seats on the install owner's shop.
 * $1 is the signed-in user id. $2 is install-owner emails.
 * The owner is the "user" row for that email. That user id must be this shop's
 * id, or an active employee user_id on the shop. employees.email is not enough.
 */
export const INSTALL_OPS_SEAT_SQL = `select me.role
  from employees me
  where me.user_id = $1
    and me.active = true
    and lower(me.role) in ('owner', 'admin')
    and exists (
      select 1
      from "user" owner_user
      where lower(trim(coalesce(owner_user.email, ''))) = any($2::text[])
        and (
          owner_user.id = me.shop_id
          or exists (
            select 1
            from employees own
            where own.shop_id = me.shop_id
              and own.user_id = owner_user.id
              and own.active = true
          )
        )
    )
  limit 1`;

export type InstallOpsSeat = {
  role: string;
  /** True when this seat is on the install owner's shop, not another company. */
  installShop: boolean;
  active?: boolean;
};

export function canSeeInstallOps(input: {
  email?: string | null;
  ownerEmails?: readonly string[] | null;
  seats?: readonly InstallOpsSeat[] | null;
}): boolean {
  const email = String(input.email ?? "").trim().toLowerCase();
  const owners = (input.ownerEmails ?? []).map((item) => String(item).trim().toLowerCase()).filter(Boolean);
  if (email && owners.includes(email)) return true;
  for (const seat of input.seats ?? []) {
    if (seat.installShop !== true || seat.active === false) continue;
    const role = String(seat.role ?? "").trim().toLowerCase();
    if (role === "owner" || role === "admin") return true;
  }
  return false;
}

/**
 * The signed-in shop seat. Role text is the employee role, not a client claim.
 * `softwareOwner` is the configured owner email (`isOwnerEmail`). The server
 * sets it from the signed-in user. A client value is never accepted.
 */
export type DiagnosticsSeat = {
  role?: string | null;
  isOwner?: boolean;
  isDeveloper?: boolean;
  /**
   * Software owner: the configured owner email. Business owner (owner role) is not this flag.
   * Business owner = read. Software owner = write.
   */
  softwareOwner?: boolean;
};

export type DiagnosticsMode = "none" | "read" | "write";

export class DiagnosticsForbiddenError extends Error {
  readonly status = 403;
  constructor() {
    super("forbidden");
    this.name = "DiagnosticsForbiddenError";
  }
}

/** Same slug as storage-volume-jobs-core `roleSlug`: "IT Admin" and "it-admin" are `it_admin`. */
function roleSlug(role?: string | null): string {
  return String(role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Diagnostics seat. The IT admin slug matches `isItAdminRole`.
 * Software owner (configured owner email), developer (platform flag or the
 * developer role), and IT admin may change it.
 * A business owner (owner role, or the owner flag without that email) may look.
 * Every other role, including admin and IT, is refused.
 * A developer who is also a business owner keeps the developer seat.
 * Business owner = read. Software owner = write.
 */
export function diagnosticsAccess(seat: DiagnosticsSeat): DiagnosticsMode {
  if (roleSlug(seat.role) === "showcase") return "read";
  if (seat.softwareOwner === true) return "write";
  if (seat.isDeveloper || roleSlug(seat.role) === "developer") return "write";
  if (roleSlug(seat.role) === "it_admin") return "write";
  if (seat.isOwner || roleSlug(seat.role) === "owner") return "read";
  return "none";
}

export function diagnosticsRead(seat: DiagnosticsSeat): boolean {
  return diagnosticsAccess(seat) !== "none";
}

export function diagnosticsWrite(seat: DiagnosticsSeat): boolean {
  return diagnosticsAccess(seat) === "write";
}

/** 200 when this Diagnostics path is allowed, 403 when the seat is refused. */
export function diagnosticsHttpStatus(seat: DiagnosticsSeat, path: "read" | "write"): 200 | 403 {
  const ok = path === "write" ? diagnosticsWrite(seat) : diagnosticsRead(seat);
  return ok ? 200 : 403;
}

/** Deploys uses the same people as the rest of Diagnostics. */
export function canSeeDeploys(me: DiagnosticsSeat): boolean {
  return diagnosticsRead(me);
}
