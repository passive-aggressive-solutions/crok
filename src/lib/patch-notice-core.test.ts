import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { SqlQuery } from "./active-sessions-core.ts";
import {
  DEFAULT_PATCH_TTL_MS,
  PATCH_NOTICE_TEXT,
  READ_PATCH_SQL,
  WRITE_PATCH_SQL,
  canEditPatchNotice,
  parseTtl,
  patchNoticeView,
  patchStatusLine,
  readPatchNotice,
  writePatchNotice,
} from "./patch-notice-core.ts";

const root = join(import.meta.dirname, "..", "..");

function laterNow(now: Date): Date {
  return new Date(now.getTime() + 1);
}

describe("patch notice span", () => {
  it("defaults to 2 hours and refuses a span that would stick", () => {
    assert.equal(parseTtl(""), DEFAULT_PATCH_TTL_MS);
    assert.equal(parseTtl("2h"), 2 * 60 * 60 * 1000);
    assert.equal(parseTtl("90m"), 90 * 60 * 1000);
    assert.equal(parseTtl("90s"), 90 * 1000);
    assert.throws(() => parseTtl("2"), /2h/);
    assert.throws(() => parseTtl("0h"), /1 minute/);
    assert.throws(() => parseTtl("30s"), /1 minute/);
    assert.throws(() => parseTtl("25h"), /24 hours/);
  });

  it("turns off after the expiry and stays off when disabled", () => {
    const now = new Date("2026-11-16T15:00:00.000Z");
    const live = patchNoticeView({ enabled: true, expires_at: new Date(now.getTime() + 60_000) }, now);
    assert.equal(live.on, true);
    assert.match(patchStatusLine(live), /on until/);
    assert.match(patchStatusLine(live), /ET/);
    assert.doesNotMatch(patchStatusLine(live), /UTC/i);
    const later = patchNoticeView({ enabled: true, expires_at: live.expiresAt }, new Date(now.getTime() + 61_000));
    assert.equal(later.on, false);
    assert.equal(later.expired, true);
    assert.match(patchStatusLine(later), /off \(expired\)/);
    const cleared = patchNoticeView({ enabled: false, expires_at: null }, laterNow(now));
    assert.equal(cleared.on, false);
    assert.equal(cleared.expired, false);
    assert.equal(patchStatusLine(cleared), "patch notice: off");
    assert.equal(patchNoticeView({ enabled: true, expires_at: null }, now).expired, true);
  });

  it("is owner or admin only", () => {
    assert.equal(canEditPatchNotice({ isOwner: true, role: "estimator" }), true);
    assert.equal(canEditPatchNotice({ role: "admin" }), true);
    assert.equal(canEditPatchNotice({ role: "Owner" }), true);
    assert.equal(canEditPatchNotice({ role: "estimator" }), false);
    assert.equal(canEditPatchNotice({ isOwner: false, role: "pm" }), false);
  });

  it("reads with a select and writes only the notice row", () => {
    assert.match(READ_PATCH_SQL, /^select /);
    assert.match(WRITE_PATCH_SQL, /insert into system_patch_notice/);
    assert.doesNotMatch(READ_PATCH_SQL, /\b(insert|update|delete)\b/i);
    const fn = readFileSync(join(root, "src/lib/patch-notice.ts"), "utf8");
    assert.match(fn, /authMiddleware/);
    assert.match(fn, /canEditPatchNotice/);
    const route = readFileSync(join(root, "src/routes/api/shell-notices.ts"), "utf8");
    assert.match(route, /authorizeRoute/);
    assert.match(route, /routeSessionUserId/);
    assert.equal(PATCH_NOTICE_TEXT, "CROK system patch being applied");
  });
});

describe("patch notice expiry in PGLite", () => {
  let close: () => Promise<void> = async () => {};
  after(async () => {
    await close();
  });

  it("is on until the stored expiry, then off without another write", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    close = () => db.close();
    const sql = readFileSync(join(root, "migrations/0217_system_patch_notice.sql"), "utf8").replace(/^set local .*$/gm, "");
    await db.exec(sql);
    const q: SqlQuery = async <T,>(text: string, params?: unknown[]) => (await db.query(text, params ?? [])).rows as T[];
    const now = new Date("2026-11-16T15:00:00.000Z");
    await writePatchNotice(q, { enabled: true, expiresAt: new Date(now.getTime() + DEFAULT_PATCH_TTL_MS), actor: "cli@example.test" });
    const live = await readPatchNotice(q, now);
    assert.equal(live.on, true);
    const expired = await readPatchNotice(q, new Date(now.getTime() + DEFAULT_PATCH_TTL_MS + 1000));
    assert.equal(expired.on, false);
    assert.equal(expired.expired, true);
    const still = await q<{ enabled: boolean }>(`select enabled from system_patch_notice where id = 1`);
    assert.equal(still[0]?.enabled, true);
    await writePatchNotice(q, { enabled: false, expiresAt: null, actor: "cli@example.test" });
    const off = await readPatchNotice(q, now);
    assert.equal(off.on, false);
    assert.equal(off.expired, false);
    assert.equal(patchStatusLine(off), "patch notice: off");
  });
});
