import { assertMayDeactivate, readEmployment, revokeSignIn, type Q as LockQ } from "./auth/employment-lock-core.ts";

/**
 * People roster: which employees.id an invite uses, and the name update that
 * stays inside one shop. The shop_id predicate is the check. Callers pass the
 * current shop from shopIdFor, never the signed-in user id.
 */

export type InviteEmployeeRow = { email: string; name: string; active: boolean };

/** employees.id + shop_id. A miss means this person is not in this shop. */
export const EMPLOYEE_FOR_INVITE_SQL =
  `select coalesce(email,'') as email, name, active from employees where id = $1 and shop_id = $2`;

export const EMPLOYEE_UPDATE_SQL = `update employees set
  name = $1,
  email = $2,
  role = $3,
  active = $4
where id = $5 and shop_id = $6
returning id`;

export type QueryRows<T> = (text: string, params?: unknown[]) => Promise<T[]>;

/** Positive employees.id. Anything else is not a row on this roster. */
export function inviteEmployeeId(id: unknown): number | null {
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
}

export async function employeeForInvite(
  q: QueryRows<InviteEmployeeRow>,
  employeeId: number,
  shopId: string,
): Promise<InviteEmployeeRow | null> {
  const row = (await q(EMPLOYEE_FOR_INVITE_SQL, [employeeId, shopId]))[0];
  return row ?? null;
}

export type RosterNameInput = {
  id: number;
  name: string;
  email: string;
  role: string;
  active: boolean;
};

/**
 * Payload for upsertEmployee. The id is employees.id. A row with no id is not
 * renamed here; the roster asks to add them first.
 */
export function employeeNameSave(emp: RosterNameInput, name: string): RosterNameInput {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Name is required.");
  const id = inviteEmployeeId(emp.id);
  if (!id) throw new Error("Add this person to the shop before changing the name.");
  return { id, name: trimmed, email: emp.email, role: emp.role, active: emp.active };
}

export type ActiveChange = { email: string; revoked: string[]; everywhere: boolean };

/** Confirm line before marking someone inactive. */
export const DEACTIVATE_CONFIRM =
  "Mark inactive? Their sign-in access and open sessions are revoked now, along with invites and reset links. Reactivating does not bring old sign-ins back; they sign in fresh.";

/**
 * Active / inactive inside one shop, in the caller's transaction. Deactivating refuses the
 * owner role and protected (software owner, developer) emails, then revokes sign-in material:
 * this shop's invites, seats and keys always, and the whole login when no active employee
 * row is left in any shop. Reactivating only flips the flag; nothing revoked comes back.
 */
export async function setEmployeeActiveInShop(
  q: LockQ,
  input: { id: number; shopId: string; active: boolean; protectedEmail: (email: string) => boolean },
): Promise<ActiveChange> {
  const id = inviteEmployeeId(input.id);
  const shopId = input.shopId.trim();
  if (!id || !shopId) throw new Error("Employee not in this shop");
  const row = (
    await q<{ role: string; email: string; user_id: string | null }>(
      `select role, coalesce(email,'') as email, user_id from employees where id = $1 and shop_id = $2`,
      [id, shopId],
    )
  )[0];
  if (!row) throw new Error("Employee not in this shop");
  if (!input.active) assertMayDeactivate(row, input.protectedEmail);
  await q(`update employees set active = $1 where id = $2 and shop_id = $3`, [input.active, id, shopId]);
  if (input.active) return { email: row.email, revoked: [], everywhere: false };
  let userId = row.user_id ?? "";
  if (!userId && row.email.trim()) {
    const reg = await q<{ ok: boolean }>(`select to_regclass('"user"') is not null as ok`);
    if (reg[0]?.ok) {
      const u = await q<{ id: string }>(`select id from "user" where lower(trim(email)) = lower(trim($1)) limit 1`, [row.email]);
      userId = u[0]?.id ?? "";
    }
  }
  const left = await readEmployment(q, userId, row.email);
  const everywhere = left.active === 0;
  const revoked = await revokeSignIn(q, { shopId, employeeId: id, userId: userId || null, email: row.email, everywhere });
  return { email: row.email, revoked, everywhere };
}

/** Shown when the invite email went out. Mail off shows the link instead. */
export function inviteSentText(email: string): string {
  return `Invite sent to ${email.trim()}`;
}

/**
 * Rename (and the rest of the employee row) only when id and shop_id match.
 * Zero rows is a refusal, not a silent no-op.
 */
export async function updateEmployeeInShop(
  q: QueryRows<{ id: number }>,
  row: RosterNameInput & { shopId: string },
): Promise<void> {
  const name = row.name.trim();
  if (!name) throw new Error("Name is required.");
  const id = inviteEmployeeId(row.id);
  const shopId = row.shopId.trim();
  if (!id || !shopId) throw new Error("Employee not in this shop");
  const updated = await q(EMPLOYEE_UPDATE_SQL, [name, row.email, row.role, row.active, id, shopId]);
  if (!updated[0]) throw new Error("Employee not in this shop");
}
