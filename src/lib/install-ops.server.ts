/**
 * Server check for Diagnostics. Looks up the signed-in email and their seat.
 * Never trusts a role string from the client.
 */
import { getSql } from "@/lib/db";
import { refreshOwners } from "@/lib/owner-store";
import { isOwnerEmail, ownerEmails } from "@/lib/shop";
import {
  INSTALL_OPS_DENIED,
  INSTALL_OPS_SEAT_SQL,
  canSeeInstallOps,
  diagnosticsAccess,
  diagnosticsRead,
  diagnosticsWrite,
  DiagnosticsForbiddenError,
  type DiagnosticsSeat,
} from "@/lib/install-ops";

export async function installOpsFor(userId: string, email: string): Promise<boolean> {
  await refreshOwners();
  const owners = ownerEmails();
  if (isOwnerEmail(email)) return true;
  if (!userId || !owners.length) return false;
  const sql = await getSql();
  const rows = await sql.query<{ role: string }>(INSTALL_OPS_SEAT_SQL, [userId, owners]);
  return canSeeInstallOps({
    email,
    ownerEmails: owners,
    seats: rows.map((row) => ({ role: row.role, installShop: true, active: true })),
  });
}

export async function assertInstallOps(userId: string): Promise<void> {
  await refreshOwners();
  const sql = await getSql();
  const who = await sql.query<{ email: string }>(
    `select coalesce(email, '') as email from "user" where id = $1`,
    [userId],
  );
  const email = who[0]?.email ?? "";
  if (!(await installOpsFor(userId, email))) throw new Error(INSTALL_OPS_DENIED);
}

/**
 * Shop seat for Diagnostics. The role comes from the employee row, not the client.
 * `softwareOwner` is `isOwnerEmail` of this user's email. Business owner = read.
 * Software owner = write.
 */
export async function diagnosticsSeatFor(userId: string): Promise<DiagnosticsSeat> {
  const { shopAccessFor } = await import("@/lib/access");
  const me = await shopAccessFor(userId);
  await refreshOwners();
  const sql = await getSql();
  const who = await sql.query<{ email: string }>(
    `select coalesce(email, '') as email from "user" where id = $1`,
    [userId],
  );
  return {
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper === true || me.platformDeveloper === true,
    softwareOwner: isOwnerEmail(who[0]?.email ?? ""),
  };
}

async function denyDiagnostics(): Promise<never> {
  const { setResponseStatus } = await import("@tanstack/react-start/server");
  setResponseStatus(403);
  throw new DiagnosticsForbiddenError();
}

/** Page and read APIs. Owner, IT admin, and developer. Everyone else is 403. */
export async function assertDiagnosticsRead(userId: string): Promise<DiagnosticsSeat> {
  const seat = await diagnosticsSeatFor(userId);
  if (!diagnosticsRead(seat)) await denyDiagnostics();
  return seat;
}

/** Edits, tests, retries, cancels, and config changes. Software owner, IT admin, and developer. A business owner is read-only. */
export async function assertDiagnosticsWrite(userId: string): Promise<DiagnosticsSeat> {
  const seat = await diagnosticsSeatFor(userId);
  if (!diagnosticsWrite(seat)) await denyDiagnostics();
  return seat;
}

export { diagnosticsAccess };
