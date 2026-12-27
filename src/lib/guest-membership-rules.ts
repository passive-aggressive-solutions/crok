/**
 * Who sees which Proxmox guests. No crypto and no server imports, so a screen module can use
 * the same rule (and the same step-up scope) the server uses. Verification lives in
 * guest-membership-core.ts.
 */
export type MembershipState = "verified" | "not-configured" | "unverifiable";

export type GuestVisibility = {
  /** "verified": the key is set and notes were read. */
  state: MembershipState;
  /** The software owner. Only the owner may see non-members. */
  owner: boolean;
  /** Owner asked to see non-CROK guests. Ignored for anyone else. */
  showNonMembers: boolean;
};

/**
 * One rule for every screen that lists Proxmox guests. Server-side.
 * - Not the owner: only verified members. Nothing at all when membership cannot be checked.
 * - Owner: members; plus non-members when the toggle is on; everything when keys are unset
 *   (the screen shows a warning).
 */
export function filterGuests<T extends { member: boolean }>(guests: readonly T[], v: GuestVisibility): T[] {
  if (!v.owner) return v.state === "verified" ? guests.filter((g) => g.member) : [];
  if (v.state !== "verified") return [...guests];
  return v.showNonMembers ? [...guests] : guests.filter((g) => g.member);
}

export function membershipNotice(v: GuestVisibility, hidden: number): string | null {
  if (v.state === "not-configured") {
    return v.owner
      ? "CROK membership is not configured on this server. Every Proxmox guest is shown to you, and none to anyone else."
      : "CROK membership is not configured, so no guests are listed.";
  }
  if (v.state === "unverifiable") {
    return v.owner
      ? "Guest notes could not be read from Proxmox, so membership is not checked. Every guest is shown to you, and none to anyone else."
      : "Guest membership could not be checked, so no guests are listed.";
  }
  if (v.owner && hidden > 0 && !v.showNonMembers) {
    return `${hidden} non-CROK guest${hidden === 1 ? " is" : "s are"} not in this list. Show non-CROK guests lists ${hidden === 1 ? "it" : "them"}, marked.`;
  }
  return null;
}

/** Step-up scope for one sign or revoke. Client and server build it the same way. */
export function membershipScope(op: "sign" | "revoke", targets: readonly { node: string; vmid: number }[]): string {
  const ids = [...new Set(targets.map((t) => `${t.node}/${t.vmid}`))].sort();
  return `${op}:${ids.join(",")}`;
}
