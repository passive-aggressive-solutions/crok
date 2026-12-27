/**
 * Install-wide "CROK system patch being applied" notice.
 * A past expiry is off. The default span is 2 hours.
 */
import { formatShopEt, type SqlQuery } from "./active-sessions-core.ts";

export const PATCH_NOTICE_TEXT = "CROK system patch being applied";
export const DEFAULT_PATCH_TTL_MS = 2 * 60 * 60 * 1000;
export const MIN_PATCH_TTL_MS = 60 * 1000;
export const MAX_PATCH_TTL_MS = 24 * 60 * 60 * 1000;

export type PatchView = {
  on: boolean;
  expired: boolean;
  expiresAt: string | null;
};

type PatchRow = {
  enabled: boolean;
  expires_at: string | Date | null;
};

export const READ_PATCH_SQL = `select enabled, expires_at from system_patch_notice where id = 1`;

export const WRITE_PATCH_SQL = `
insert into system_patch_notice (id, enabled, expires_at, updated_at, updated_by)
values (1, $1, $2, now(), $3)
on conflict (id) do update
  set enabled = excluded.enabled,
      expires_at = excluded.expires_at,
      updated_at = now(),
      updated_by = excluded.updated_by
`;

/** Empty means the default 2 hours. `2h`, `30m`, and `90s` are accepted. */
export function parseTtl(raw: string): number {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return DEFAULT_PATCH_TTL_MS;
  const match = /^(\d+)(h|m|s)$/.exec(text);
  if (!match) throw new Error("Use --ttl 2h, 30m, or 90s. The span is from 1 minute through 24 hours.");
  const n = Number(match[1]);
  const unit = match[2];
  const ms = unit === "h" ? n * 3_600_000 : unit === "m" ? n * 60_000 : n * 1_000;
  if (!Number.isInteger(n) || n < 1 || ms < MIN_PATCH_TTL_MS || ms > MAX_PATCH_TTL_MS) {
    throw new Error("Use --ttl 2h, 30m, or 90s. The span is from 1 minute through 24 hours.");
  }
  return ms;
}

export function patchExpiry(now: Date, ttlMs: number): Date {
  return new Date(now.getTime() + ttlMs);
}

export function patchNoticeView(row: PatchRow | undefined, now: Date): PatchView {
  if (!row?.enabled) return { on: false, expired: false, expiresAt: null };
  if (!row.expires_at) return { on: false, expired: true, expiresAt: null };
  const exp = row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  if (Number.isNaN(exp.getTime()) || exp.getTime() <= now.getTime()) {
    return { on: false, expired: true, expiresAt: Number.isNaN(exp.getTime()) ? null : exp.toISOString() };
  }
  return { on: true, expired: false, expiresAt: exp.toISOString() };
}

export function patchStatusLine(view: PatchView): string {
  if (view.on && view.expiresAt) return `patch notice: on until ${formatShopEt(view.expiresAt)}`;
  if (view.expired) return "patch notice: off (expired)";
  return "patch notice: off";
}

export function canEditPatchNotice(me: { isOwner?: boolean; role?: string }): boolean {
  const role = (me.role ?? "").trim().toLowerCase();
  return me.isOwner === true || role === "owner" || role === "admin";
}

export async function readPatchNotice(q: SqlQuery, now: Date): Promise<PatchView> {
  const rows = await q<PatchRow>(READ_PATCH_SQL);
  return patchNoticeView(rows[0], now);
}

export async function writePatchNotice(
  q: SqlQuery,
  input: { enabled: boolean; expiresAt: Date | null; actor: string },
): Promise<void> {
  await q(WRITE_PATCH_SQL, [input.enabled, input.expiresAt, input.actor.slice(0, 200)]);
}
