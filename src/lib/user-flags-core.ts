/**
 * Stored Developer flag. Not Developer Test Mode.
 * Developer Test Mode only copies approval mail. This flag is the developer seat:
 * every module, shop access, price approvals, and locks.
 *
 * The hardcoded email list, the developer role, and the dev-user session still
 * grant that seat when the flag is off. Each of those grants writes one
 * auth_event_log row. The list stays until that count has been zero for 14 days.
 */
import { hashEmail } from "./auth/reset-core.ts";
import { commitMajorStep, type MajorProof, type Q } from "./auth/mfa-methods-core.ts";

export type { Q };

export const DEVELOPER_FLAG = "developer";
export const LEGACY_DEVELOPER_EVENT = "legacy developer grant";
export const DEVELOPER_FLAG_EVENT = "developer_flag";

export const DEVELOPER_FLAG_FORBIDDEN = "Only an owner or admin can change the Developer flag.";
export const DEVELOPER_FLAG_SELF = "You cannot grant the Developer flag to yourself.";
export const DEVELOPER_FLAG_LAST = "Only an owner can turn off the last developer.";
export const DEVELOPER_FLAG_NO_USER = "That person has no sign-in account yet.";

export type DeveloperBits = {
  isDeveloper: boolean;
  /** Legacy rule granted developer and the stored flag is off. */
  legacyDeveloper: boolean;
  /** Stored flag, developer email, or the dev-user session. Not a shop role. */
  platformDeveloper: boolean;
};

/** Flag or the legacy rule. The shop role alone is not a platform developer. */
export function developerBitsFor(input: {
  userId: string;
  role: string;
  developerFlag: boolean;
  developerEmail: boolean;
}): DeveloperBits {
  const legacy = input.developerEmail || input.userId === "dev-user" || input.role === "developer";
  return {
    isDeveloper: input.developerFlag || legacy,
    legacyDeveloper: legacy && !input.developerFlag,
    platformDeveloper: input.developerFlag || input.developerEmail || input.userId === "dev-user",
  };
}

export function flagBit(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

export function canEditDeveloperFlag(actor: { isOwner: boolean; role: string }): boolean {
  if (actor.isOwner) return true;
  const role = actor.role.trim().toLowerCase();
  return role === "owner" || role === "admin";
}

export function developerFlagSentence(name: string, enabled: boolean): string {
  const who = name.trim() || "that person";
  return enabled
    ? `{who} turned the Developer flag on for ${who}.`
    : `{who} turned the Developer flag off for ${who}.`;
}

export type ToggleGate =
  | { ok: true; unchanged: boolean }
  | { ok: false; error: string };

/** Owner or admin. No self-grant. Only an owner turns off the last stored developer. */
export function developerToggleGate(input: {
  actorId: string;
  actorIsOwner: boolean;
  actorRole: string;
  targetUserId: string;
  targetExists: boolean;
  enabled: boolean;
  targetEnabled: boolean;
  enabledCount: number;
}): ToggleGate {
  if (!canEditDeveloperFlag({ isOwner: input.actorIsOwner, role: input.actorRole })) {
    return { ok: false, error: DEVELOPER_FLAG_FORBIDDEN };
  }
  const target = input.targetUserId.trim();
  if (!target || !input.targetExists) return { ok: false, error: DEVELOPER_FLAG_NO_USER };
  if (input.enabled && input.actorId === target) return { ok: false, error: DEVELOPER_FLAG_SELF };
  if (!input.enabled && input.targetEnabled && input.enabledCount <= 1 && !input.actorIsOwner) {
    return { ok: false, error: DEVELOPER_FLAG_LAST };
  }
  return { ok: true, unchanged: input.targetEnabled === input.enabled };
}

/**
 * Dialog next to the control, inside the viewport, with no inner scroller.
 * The page behind it may scroll. This box does not.
 */
export function developerDialogBox(
  anchor: { top: number; bottom: number; left: number },
  viewport: { width: number; height: number; left?: number; top?: number },
): { top: number; left: number; width: number; maxHeight: number } {
  const margin = 8;
  const originLeft = viewport.left ?? 0;
  const originTop = viewport.top ?? 0;
  const right = originLeft + viewport.width;
  const bottomEdge = originTop + viewport.height;
  const width = Math.min(352, Math.max(0, right - originLeft - margin * 2));
  const minLeft = originLeft + margin;
  const maxLeft = Math.max(minLeft, right - width - margin);
  const left = Math.min(Math.max(minLeft, anchor.left), maxLeft);
  const cap = Math.max(0, bottomEdge - originTop - margin * 2);
  const want = Math.min(360, cap);
  const below = Math.max(0, bottomEdge - anchor.bottom - margin);
  const above = Math.max(0, anchor.top - originTop - margin);
  if (Math.max(below, above) >= want) {
    const placeBelow = below >= above;
    const top = placeBelow ? anchor.bottom + margin : anchor.top - margin - want;
    const minTop = originTop + margin;
    const maxTop = Math.max(minTop, bottomEdge - margin - want);
    return { top: Math.min(Math.max(minTop, top), maxTop), left, width, maxHeight: want };
  }
  return { top: originTop + margin, left, width, maxHeight: cap };
}

function missingRelation(err: unknown, table: string): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(table) && /does not exist/i.test(message);
}

export async function developerFlagOn(q: Q, userId: string): Promise<boolean> {
  if (!userId) return false;
  try {
    const rows = await q<{ enabled: boolean | string | number }>(
      `select enabled from user_flags where user_id = $1 and flag = $2`,
      [userId, DEVELOPER_FLAG],
    );
    return flagBit(rows[0]?.enabled);
  } catch (err) {
    if (missingRelation(err, "user_flags")) return false;
    throw err;
  }
}

export async function enabledDeveloperCount(q: Q): Promise<number> {
  const rows = await q<{ n: number }>(
    `select count(*)::int as n from user_flags where flag = $1 and enabled`,
    [DEVELOPER_FLAG],
  );
  return Number(rows[0]?.n ?? 0);
}

/** One row each time the legacy path grants developer to someone without the flag. */
export async function recordLegacyDeveloperGrant(q: Q, userId: string, email: string): Promise<void> {
  try {
    await q(
      `insert into auth_event_log (event, user_id, email_hash, ip, detail) values ($1, $2, $3, '', $4)`,
      [LEGACY_DEVELOPER_EVENT, userId || "", hashEmail(email || ""), "flag absent"],
    );
  } catch (err) {
    if (missingRelation(err, "auth_event_log")) return;
    throw err;
  }
}

export async function legacyDeveloperGrantCount(q: Q): Promise<{ total: number; recent: number }> {
  const rows = await q<{ total: number; recent: number }>(
    `select count(*)::int as total,
            count(*) filter (where at > now() - interval '14 days')::int as recent
       from auth_event_log
      where event = $1`,
    [LEGACY_DEVELOPER_EVENT],
  );
  return { total: Number(rows[0]?.total ?? 0), recent: Number(rows[0]?.recent ?? 0) };
}

async function targetExists(q: Q, userId: string): Promise<boolean> {
  const rows = await q<{ id: string }>(`select id from "user" where id = $1`, [userId]);
  return Boolean(rows[0]?.id);
}

async function personName(q: Q, userId: string): Promise<string> {
  const rows = await q<{ name: string }>(
    `select name from employees where user_id = $1 and coalesce(btrim(name), '') <> '' order by active desc, id limit 1`,
    [userId],
  );
  return rows[0]?.name?.trim() || "that person";
}

export type DeveloperToggleInput = {
  actorId: string;
  actorIsOwner: boolean;
  actorRole: string;
  targetUserId: string;
  enabled: boolean;
  sessionId: string;
};

async function gateFor(q: Q, input: DeveloperToggleInput): Promise<ToggleGate> {
  return developerToggleGate({
    actorId: input.actorId,
    actorIsOwner: input.actorIsOwner,
    actorRole: input.actorRole,
    targetUserId: input.targetUserId,
    targetExists: await targetExists(q, input.targetUserId),
    enabled: input.enabled,
    targetEnabled: await developerFlagOn(q, input.targetUserId),
    enabledCount: await enabledDeveloperCount(q),
  });
}

/** Refuses before a step-up grant is spent. */
export async function assertDeveloperToggle(q: Q, input: DeveloperToggleInput): Promise<void> {
  const gate = await gateFor(q, input);
  if (!gate.ok) throw new Error(gate.error);
}

export type DeveloperToggleResult = {
  ok: true;
  enabled: boolean;
  changed: boolean;
  sentence: string;
  proof: MajorProof | null;
};

/**
 * Spend the step-up grant, then write the flag. Turning it off revokes that
 * person's other sessions in the same transaction. The caller wraps both.
 */
export async function commitDeveloperToggle(
  q: Q,
  input: DeveloperToggleInput & { grantId: string; env: Record<string, string | undefined> },
): Promise<DeveloperToggleResult> {
  await assertDeveloperToggle(q, input);
  const { value, proof } = await commitMajorStep(
    q,
    input.actorId,
    "people.developer",
    input.grantId,
    input.env,
    input.targetUserId.trim(),
    async () => {
      const gate = await gateFor(q, input);
      if (!gate.ok) throw new Error(gate.error);
      const name = await personName(q, input.targetUserId.trim());
      const sentence = developerFlagSentence(name, input.enabled);
      if (gate.unchanged) return { enabled: input.enabled, changed: false, sentence };
      const target = input.targetUserId.trim();
      const note = input.enabled ? "granted" : "revoked";
      if (input.enabled) {
        await q(
          `insert into user_flags (user_id, flag, enabled, granted_by, granted_at, revoked_by, revoked_at, note)
           values ($1, $2, true, $3, now(), null, null, $4)
           on conflict (user_id, flag) do update set
             enabled = true,
             granted_by = excluded.granted_by,
             granted_at = now(),
             revoked_by = null,
             revoked_at = null,
             note = excluded.note`,
          [target, DEVELOPER_FLAG, input.actorId, note],
        );
      } else {
        await q(
          `insert into user_flags (user_id, flag, enabled, granted_by, granted_at, revoked_by, revoked_at, note)
           values ($1, $2, false, $3, now(), $3, now(), $4)
           on conflict (user_id, flag) do update set
             enabled = false,
             revoked_by = excluded.revoked_by,
             revoked_at = now(),
             note = excluded.note`,
          [target, DEVELOPER_FLAG, input.actorId, note],
        );
        await revokeOtherSessions(q, target, input.actorId === target ? input.sessionId : "");
      }
      await q(
        `insert into auth_event_log (event, user_id, email_hash, ip, detail) values ($1, $2, '', '', $3)`,
        [DEVELOPER_FLAG_EVENT, input.actorId, `${input.enabled ? "on" : "off"} ${target}`.slice(0, 300)],
      );
      return { enabled: input.enabled, changed: true, sentence };
    },
  );
  return { ok: true, ...value, proof };
}

/** End every sign-in except the one to keep. An empty keep ends all of them. */
export async function revokeOtherSessions(q: Q, userId: string, keepSessionId: string): Promise<number> {
  const keep = keepSessionId.trim();
  const rows = keep
    ? await q<{ id: string }>(`delete from "session" where "userId" = $1 and id <> $2 returning id`, [userId, keep])
    : await q<{ id: string }>(`delete from "session" where "userId" = $1 returning id`, [userId]);
  return rows.length;
}
