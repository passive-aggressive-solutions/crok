/**
 * Words for the Diagnostics office / remote line.
 * No Node imports: the Diagnostics screen loads this in the browser.
 */

export type GateMode = "off" | "report" | "enforce";
export type IngressClass = "lan" | "tunnel" | "unknown";
export type GatePlace = "office" | "remote";

export function remoteGatePlaceLine(place: GatePlace, mode: GateMode): string {
  return `Office / remote: ${place}. Gate: ${mode}.`;
}

export function remoteGateCountLine(count: number): string {
  return `Would refuse, last 24 hours: ${count}.`;
}

/** Email is the person record looked up for this user id. It is not stored on the audit row. */
export function remoteGateRecentLine(row: { email: string; userId: string; ingress: string; reason: string; trustedIp: string; hits: number }): string {
  const who = row.email.trim() || row.userId.trim() || "Not signed in";
  const hits = row.hits > 1 ? ` · ${row.hits}` : "";
  return `${who} · ${row.ingress} · ${row.reason} · ${row.trustedIp}${hits}`;
}

/**
 * The would-refuse count is for the people who can open Diagnostics:
 * owner, admin, IT admin, and developer. Other roles do not see it.
 */
export function remoteGateCountVisible(seat: { isOwner?: boolean; isDeveloper?: boolean; role?: string | null }): boolean {
  if (seat.isOwner || seat.isDeveloper) return true;
  const role = String(seat.role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return role === "owner" || role === "admin" || role === "it_admin" || role === "developer";
}
