import { mintOfficeAdminTicket } from "./office-ticket.server";

const SIGNER = "https://office.crok.us.com";

export type CubbyTransfer = { files: number; trash: number; bytes?: number; folder?: string };

/**
 * Move one user's whole My Files cubby (files + trash) into another user's
 * cubby under "Transferred/<label>". The signer checks the admin ticket and
 * writes the audit entries (both users + the admin log). Server-side only.
 */
export async function transferCubby(
  adminUserId: string,
  fromUid: string,
  toUid: string,
  label: string,
): Promise<CubbyTransfer> {
  const { ticket } = mintOfficeAdminTicket(adminUserId);
  const res = await fetch(`${SIGNER}/crok/cubby/admin/transfer`, {
    method: "POST",
    headers: { authorization: `Bearer ${ticket}`, "content-type": "application/json" },
    body: JSON.stringify({ from: fromUid, to: toUid, label }),
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
  const body = (await res.json().catch(() => ({}))) as CubbyTransfer & { error?: string };
  if (!res.ok) throw new Error(body.error || `My Files host answered ${res.status}`);
  return body;
}
