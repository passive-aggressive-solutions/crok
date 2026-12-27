/**
 * Default MFA method and the step-up gate for a major delete, import, or restore.
 *
 * Allowed methods, easiest and strongest first: passkey (WebAuthn), a one-time
 * https email link with no numeric code, and the authenticator already on the
 * account. SMS and a code written in an email are not methods. A fallback is
 * only another method this person has enrolled.
 *
 * Login stays a per-device pass (shop_mfa_ok). This grant is a second, short
 * check for the destructive action. It does not replace that pass.
 *
 * Catalog purge checks the account password in step-up.ts (`confirmAccountPassword`)
 * before `requireMajorStepUp`. The default-method gate is this file.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { mfaRequiredForRequests } from "./auth-mode.ts";
import { totpOk } from "../totp.ts";

export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const MFA_METHODS = ["passkey", "email", "totp"] as const;
export type MfaMethod = (typeof MFA_METHODS)[number];

export const MAJOR_ACTIONS = {
  "catalog.purge": { kind: "delete", label: "purge this catalog" },
  "catalog.purge-unused": { kind: "delete", label: "purge unused catalogs" },
  "company.export": { kind: "export", label: "export this company" },
  "company.restore": { kind: "restore", label: "restore this company" },
  "company.reset": { kind: "delete", label: "reset this company" },
  "company.add-shop": { kind: "access", label: "add a shop" },
  "company.sample-load": { kind: "import", label: "load the family sample companies" },
  "company.sample-remove": { kind: "delete", label: "remove the family sample companies" },
  "people.remove": { kind: "delete", label: "remove these people" },
  "people.developer": { kind: "access", label: "change the Developer flag" },
  "section.remove": { kind: "delete", label: "remove this section" },
  "workbook.import": { kind: "import", label: "import this workbook", hold: true },
  "assembly.blocks": { kind: "import", label: "sync assembly blocks from the sheet" },
  "workbook.history": { kind: "delete", label: "remove old import history" },
  "passkey.reset": { kind: "delete", label: "reset passkeys for this person" },
  "passkey.only": { kind: "access", label: "change passkey-only sign-in" },
  "parts.merge": { kind: "delete", label: "merge duplicate parts" },
  "contract.sign": { kind: "sign", label: "sign this contract review" },
  "ai.grok": { kind: "integrate", label: "turn on Grok" },
  "ai.lab-gpu": { kind: "integrate", label: "pause chat AI and OCR for the lab GPU" },
  "accounting.import": { kind: "import", label: "import into the books" },
  "directory.import": { kind: "import", label: "import these people" },
  "people.outlook": { kind: "import", label: "import these Outlook contacts" },
  "people.outlook-undo": { kind: "delete", label: "undo this Outlook import" },
  "shared.import": { kind: "import", label: "import this file" },
  "system.import": { kind: "import", label: "import this business material" },
  "shared.undo": { kind: "delete", label: "undo this import" },
  "estimating.undo": { kind: "delete", label: "undo this workbook import", hold: true },
  "assembly.import": { kind: "import", label: "import these assemblies" },
  "pricelist.submit": { kind: "import", label: "submit this price list" },
  "pricelist.decide": { kind: "import", label: "approve or reject this price list" },
  "files.purge": { kind: "delete", label: "permanently delete this file" },
  "files.restore": { kind: "restore", label: "restore this file from Trash" },
  "files.retention": { kind: "delete", label: "change how long Trash keeps files" },
  "myfiles.purge": { kind: "delete", label: "permanently delete this file from My Files" },
  "volume.retire": { kind: "delete", label: "retire this volume record" },
  "volume.restore": { kind: "restore", label: "restore this volume record" },
  "attachment.delete": { kind: "delete", label: "delete this estimate file" },
  "builder.area": { kind: "delete", label: "delete this area and what it holds" },
  "catalog.retire": { kind: "delete", label: "retire this catalog" },
  "catalog.restore": { kind: "restore", label: "bring this catalog back" },
  "catalog.duplicate-nocost": { kind: "import", label: "create a price catalog at zero cost" },
  "drawing.force-unlock": { kind: "access", label: "force-unlock this drawing" },
  "drawing.delete": { kind: "delete", label: "delete this drawing" },
  "drawing.purge": { kind: "delete", label: "purge drawing vault files" },
  "drawing.restore": { kind: "restore", label: "restore this drawing" },
  "drawing.import": { kind: "import", label: "import drawings" },
  "drawing.import-undo": { kind: "delete", label: "undo this drawing import" },
  "drawing.structure": { kind: "delete", label: "change the drawing vault structure" },
  "drawing.settings": { kind: "access", label: "change drawing vault settings" },
  "drawing.loadtest-cleanup": { kind: "delete", label: "remove load-test drawings" },
  "manufacture.bom-import": { kind: "import", label: "import these kit lines" },
  "manufacture.bom-delete": { kind: "delete", label: "delete these kit lines" },
  "manufacture.routing-import": { kind: "import", label: "import these routing templates" },
  "manufacture.routing-delete": { kind: "delete", label: "delete these routing templates" },
  "manufacture.ul-label-import": { kind: "import", label: "import these UL label serials" },
  "manufacture.ul-label-void": { kind: "delete", label: "void these UL labels" },
  "manufacture.ul-label-delete": { kind: "delete", label: "delete these UL labels" },
  "manufacture.qc-import": { kind: "import", label: "import these QC templates" },
  "manufacture.qc-delete": { kind: "delete", label: "delete these QC templates" },
  "manufacture.ncr-import": { kind: "import", label: "import these nonconformance reports" },
  "manufacture.ncr-delete": { kind: "delete", label: "delete these nonconformance reports" },
  "receiving.stock-import": { kind: "import", label: "import stock balances" },
  "receiving.ledger-delete": { kind: "delete", label: "delete stock ledger rows" },
  "shipping.delete": { kind: "delete", label: "delete these shipments" },
  "shipping.import": { kind: "import", label: "import these shipments" },
  "stock.negative-override": { kind: "access", label: "ship or pick more than the bin has" },
  "api.key": { kind: "access", label: "create an API key" },
  "module.switch": { kind: "access", label: "turn a module on or off" },
  "module.scope": { kind: "access", label: "change this module's scope" },
  "cluster.membership": { kind: "access", label: "sign or revoke CROK guest membership" },
  "mail.repin": { kind: "access", label: "re-pin the Proton Mail Bridge certificate" },
  "merge.approve": { kind: "access", label: "approve this merge" },
  "deploy.approve": { kind: "access", label: "approve this deploy" },
  "coder.autonomy": { kind: "access", label: "change how far the coder may go on its own" },
  "lan_only.set": { kind: "access", label: "change LAN-only mode" },
} as const;

export type MajorAction = keyof typeof MAJOR_ACTIONS;

export const ENROLL_EMAIL_ACTION = "method.enroll-email";

const majorActionNames = Object.keys(MAJOR_ACTIONS) as [MajorAction, ...MajorAction[]];

/** Step-up request actions. Derived from MAJOR_ACTIONS so a new key cannot be left off. */
export const majorActionName = z.enum(majorActionNames);

export const beginMajorStepUpInput = z.object({
  action: majorActionName,
  scope: z.string().max(200),
  method: z.string().max(32).optional(),
});

export const finishTotpMajorStepInput = z.object({
  action: majorActionName,
  scope: z.string().max(200),
  code: z.string().min(6).max(8),
});

const STEP_UP_NOTE = "That confirmation could not start. Try again.";

/** A Zod dump is not a note. Human errors from enroll, passkey, and email stay as they are. */
export function majorStepFailureNote(err: unknown): string {
  const message = err instanceof Error ? err.message : "That check did not match.";
  const start = message.trimStart();
  if (start.startsWith("[") || start.startsWith("{")) return STEP_UP_NOTE;
  return message;
}

/** A failed begin or finish leaves the dialog ungranted and still asking. */
export function majorStepFailureResult(err: unknown): { note: string; grant: null; done: false } {
  return { note: majorStepFailureNote(err), grant: null, done: false };
}

/**
 * What the status payload allows before a challenge.
 * Only an explicit required:false skips the prompt. A missing flag fails closed.
 */
export function majorStepDecision(status: {
  loaded: boolean;
  failed: boolean;
  required?: boolean;
}): { grant: "" | null; prompt: boolean; confirmed: boolean } {
  if (status.failed || !status.loaded || typeof status.required !== "boolean") {
    return { grant: null, prompt: false, confirmed: false };
  }
  if (status.required === false) return { grant: "", prompt: false, confirmed: true };
  return { grant: null, prompt: true, confirmed: false };
}

export const STEP_UP_NONE = "Enroll a passkey, a secure email link, or an authenticator before this. Nothing was changed.";
export const STEP_UP_METHOD = "That method is not enrolled on this account. Nothing was changed.";
export const STEP_UP_BAD = "That check did not match. Nothing was changed.";
export const STEP_UP_LOCK = "Too many bad checks. Wait 15 minutes. Nothing was changed.";
export const STEP_UP_GRANT = "Confirm with your sign-in method first. Nothing was changed.";
export const STEP_UP_EXPIRED = "That confirmation expired. Ask again. Nothing was changed.";
export const STEP_UP_USED = "That confirmation was already used. Nothing was changed.";
export const EMAIL_NEEDS_HTTPS = "Secure email needs an https address. Use a passkey or the authenticator.";
export const EMAIL_PLAINTEXT = "That message is not a secure link.";
export const SMS_FORBIDDEN = "Text-message codes are not a sign-in method.";

const FORBIDDEN = new Set(["sms", "sms-otp", "email-otp", "otp-email", "email-code", "plaintext"]);
const CHALLENGE_MS = 10 * 60 * 1000;
const GRANT_MS = 10 * 60 * 1000;
const HOLD_MS = 30 * 60 * 1000;
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export type MethodRow = { method: MfaMethod; isDefault: boolean; locked: boolean };

type StepFail = { ok: false; message: string };
type StepOk = { ok: true; grantId: string; method: MfaMethod };

export function stepUpRequired(env: Record<string, string | undefined>): boolean {
  return mfaRequiredForRequests(env);
}

export function parseMethod(raw: string): MfaMethod {
  const method = String(raw ?? "").trim().toLowerCase();
  if (FORBIDDEN.has(method) || method.includes("sms")) throw new Error(SMS_FORBIDDEN);
  if (method === "passkey" || method === "email" || method === "totp") return method;
  throw new Error(STEP_UP_METHOD);
}

export function cleanScope(raw: string): string {
  return String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
}

export function newId(): string {
  return randomBytes(16).toString("hex");
}

export function newEmailToken(): string {
  const token = randomBytes(32).toString("base64url");
  if (!TOKEN_RE.test(token)) throw new Error(EMAIL_PLAINTEXT);
  return token;
}

export function hashLinkToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function emailStepUrl(origin: string, token: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(EMAIL_NEEDS_HTTPS);
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error(EMAIL_NEEDS_HTTPS);
  if (!TOKEN_RE.test(token)) throw new Error(EMAIL_PLAINTEXT);
  return `${url.origin}/mfa?link=${token}`;
}

export function actionLabel(action: string): string {
  if (action === ENROLL_EMAIL_ACTION) return "add a secure email link to your account";
  if (action in MAJOR_ACTIONS) return MAJOR_ACTIONS[action as MajorAction].label;
  throw new Error(STEP_UP_GRANT);
}

/** Subject and body carry one https link. No numeric code, and the token is not repeated beside the link. */
export function emailStepMessage(origin: string, token: string, action: string): { subject: string; text: string; url: string } {
  const url = emailStepUrl(origin, token);
  const subject = "Confirm this CROK action";
  const text = [
    `Confirm this in CROK: ${actionLabel(action)}.`,
    "Open the secure link once. It expires in 10 minutes.",
    url,
    "If you did not ask for this, ignore this message.",
  ].join("\n\n");
  const body = text.split(url).join(" ");
  if (/\b\d{4,8}\b/.test(subject) || /\b\d{4,8}\b/.test(body)) throw new Error(EMAIL_PLAINTEXT);
  if (!text.includes(url) || !url.startsWith("https://")) throw new Error(EMAIL_NEEDS_HTTPS);
  if (body.includes(token)) throw new Error(EMAIL_PLAINTEXT);
  return { subject, text, url };
}

function cleanMethods(rows: MethodRow[]): MethodRow[] {
  return rows.filter((row) => Boolean(row) && (MFA_METHODS as readonly string[]).includes(row.method));
}

/** The marked default, or the first enrolled method when none is marked. */
export function fallbackMethod(rows: MethodRow[]): MfaMethod | null {
  const clean = cleanMethods(rows);
  if (!clean.length) return null;
  return clean.find((row) => row.isDefault)?.method ?? clean[0].method;
}

export function chooseMethod(rows: MethodRow[], requested?: string): { method: MfaMethod; fallbacks: MfaMethod[] } {
  const clean = cleanMethods(rows);
  const enrolled = clean.map((row) => row.method);
  if (!enrolled.length) throw new Error(STEP_UP_NONE);
  let method: MfaMethod;
  if (requested) {
    method = parseMethod(requested);
    if (!enrolled.includes(method)) throw new Error(STEP_UP_METHOD);
  } else {
    method = fallbackMethod(clean) ?? clean[0].method;
  }
  const picked = clean.find((row) => row.method === method);
  if (picked?.locked) throw new Error(STEP_UP_LOCK);
  return { method, fallbacks: enrolled.filter((item) => item !== method) };
}

function at(value: string | Date | null | undefined): number {
  if (!value) return 0;
  const n = new Date(value).getTime();
  return Number.isFinite(n) ? n : 0;
}

export async function listMethods(q: Q, userId: string, now = Date.now()): Promise<MethodRow[]> {
  const rows = await q<{ method: string; is_default: boolean; locked_until: string | null }>(
    `select method, is_default, locked_until from shop_mfa_method where user_id = $1 order by enrolled_at`,
    [userId],
  );
  return rows.map((row) => ({
    method: parseMethod(row.method),
    isDefault: Boolean(row.is_default),
    locked: at(row.locked_until) > now,
  }));
}

export async function offerAnswered(q: Q, userId: string): Promise<boolean> {
  const rows = await q<{ user_id: string }>(`select user_id from shop_mfa_offer where user_id = $1`, [userId]);
  return rows.length > 0;
}

export async function answerOffer(q: Q, userId: string): Promise<void> {
  await q(
    `insert into shop_mfa_offer (user_id, answered_at) values ($1, now())
     on conflict (user_id) do nothing`,
    [userId],
  );
}

export async function enrollMethod(q: Q, userId: string, method: MfaMethod, makeDefault: boolean): Promise<void> {
  await q(
    `insert into shop_mfa_method (user_id, method, is_default, enrolled_at)
     values ($1, $2, false, now())
     on conflict (user_id, method) do nothing`,
    [userId, method],
  );
  const defaults = await q(`select 1 as ok from shop_mfa_method where user_id = $1 and is_default`, [userId]);
  if (makeDefault || defaults.length === 0) await setDefaultMethod(q, userId, method);
}

export async function setDefaultMethod(q: Q, userId: string, method: MfaMethod): Promise<void> {
  const enrolled = await q(`select method from shop_mfa_method where user_id = $1 and method = $2`, [userId, method]);
  if (!enrolled.length) throw new Error(STEP_UP_METHOD);
  await q(`update shop_mfa_method set is_default = false where user_id = $1`, [userId]);
  await q(`update shop_mfa_method set is_default = true where user_id = $1 and method = $2`, [userId, method]);
}

export async function recordTotpMethod(q: Q, userId: string): Promise<void> {
  await enrollMethod(q, userId, "totp", false);
}

export async function clearUserMfaMethods(q: Q, userId: string): Promise<void> {
  await q(`delete from shop_mfa_passkey where user_id = $1`, [userId]);
  await q(`delete from shop_mfa_challenge where user_id = $1`, [userId]);
  await q(`delete from shop_mfa_step where user_id = $1`, [userId]);
  await q(`delete from shop_mfa_hold where user_id = $1`, [userId]);
  await q(`delete from shop_mfa_method where user_id = $1`, [userId]);
  await q(`delete from shop_mfa_offer where user_id = $1`, [userId]);
}

export async function savePasskey(
  q: Q,
  userId: string,
  cred: { id: string; publicKey: string; counter: number; transports: string; label?: string },
  makeDefault: boolean,
): Promise<void> {
  await q(
    `insert into shop_mfa_passkey (id, user_id, public_key, counter, transports, label)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (id) do nothing`,
    [cred.id, userId, cred.publicKey, cred.counter, cred.transports, (cred.label ?? "").slice(0, 80)],
  );
  await enrollMethod(q, userId, "passkey", makeDefault);
}

export async function passkeysFor(q: Q, userId: string): Promise<{ id: string; publicKey: string; counter: number; transports: string }[]> {
  const rows = await q<{ id: string; public_key: string; counter: number | string; transports: string }>(
    `select id, public_key, counter, transports from shop_mfa_passkey where user_id = $1 order by created_at`,
    [userId],
  );
  return rows.map((row) => ({
    id: row.id,
    publicKey: row.public_key,
    counter: Number(row.counter) || 0,
    transports: row.transports,
  }));
}

export async function bumpPasskeyCounter(q: Q, id: string, counter: number): Promise<void> {
  await q(`update shop_mfa_passkey set counter = $2, last_used_at = now() where id = $1 and counter <= $2`, [id, counter]);
}

async function noteMethodFail(q: Q, userId: string, method: MfaMethod, now: number): Promise<StepFail> {
  const rows = await q<{ fails: number }>(
    `select fails from shop_mfa_method where user_id = $1 and method = $2`,
    [userId, method],
  );
  const fails = Number(rows[0]?.fails || 0) + 1;
  const lock = fails >= LOCK_AFTER ? new Date(now + LOCK_MS).toISOString() : null;
  await q(`update shop_mfa_method set fails = $3, locked_until = $4 where user_id = $1 and method = $2`, [
    userId,
    method,
    fails,
    lock,
  ]);
  return { ok: false, message: lock ? STEP_UP_LOCK : STEP_UP_BAD };
}

async function clearMethodFail(q: Q, userId: string, method: MfaMethod): Promise<void> {
  await q(`update shop_mfa_method set fails = 0, locked_until = null where user_id = $1 and method = $2`, [userId, method]);
}

async function insertGrant(
  q: Q,
  userId: string,
  action: string,
  scope: string,
  method: MfaMethod,
  challengeId: string,
  now: number,
): Promise<string> {
  const grantId = newId();
  await q(
    `insert into shop_mfa_step (id, user_id, action, scope, method, challenge_id, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [grantId, userId, action, scope, method, challengeId, new Date(now + GRANT_MS).toISOString()],
  );
  return grantId;
}

export async function openChallenge(
  q: Q,
  userId: string,
  kind: "passkey-reg" | "passkey-auth" | "email-link",
  action: string,
  scope: string,
  challenge: string,
  method: MfaMethod | "",
  now = Date.now(),
): Promise<string> {
  const id = newId();
  await q(
    `insert into shop_mfa_challenge (id, user_id, kind, action, scope, method, challenge, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, userId, kind, action, cleanScope(scope), method, challenge, new Date(now + CHALLENGE_MS).toISOString()],
  );
  return id;
}

export async function peekChallenge(
  q: Q,
  userId: string,
  id: string,
  kind: "passkey-reg" | "passkey-auth" | "email-link",
  now = Date.now(),
): Promise<{ challenge: string; action: string; scope: string } | StepFail> {
  const rows = await q<{ challenge: string; action: string; scope: string; expires_at: string }>(
    `select challenge, action, scope, expires_at from shop_mfa_challenge
      where id = $1 and user_id = $2 and kind = $3 and used_at is null`,
    [id, userId, kind],
  );
  const row = rows[0];
  if (!row || at(row.expires_at) <= now) return { ok: false, message: STEP_UP_EXPIRED };
  return { challenge: row.challenge, action: row.action, scope: row.scope };
}

export async function takeChallenge(
  q: Q,
  userId: string,
  id: string,
  kind: "passkey-reg" | "passkey-auth" | "email-link",
  now = Date.now(),
): Promise<{ challenge: string; action: string; scope: string } | StepFail> {
  const rows = await q<{ challenge: string; action: string; scope: string; used_at: string | null; expires_at: string }>(
    `update shop_mfa_challenge set used_at = $4
      where id = $1 and user_id = $2 and kind = $3 and used_at is null and expires_at > $4
      returning challenge, action, scope, used_at, expires_at`,
    [id, userId, kind, new Date(now).toISOString()],
  );
  const row = rows[0];
  if (!row) return { ok: false, message: STEP_UP_EXPIRED };
  return { challenge: row.challenge, action: row.action, scope: row.scope };
}

export async function beginEmailLink(
  q: Q,
  userId: string,
  action: string,
  scope: string,
  origin: string,
  now = Date.now(),
): Promise<{ challengeId: string; message: { subject: string; text: string; url: string } }> {
  actionLabel(action);
  const token = newEmailToken();
  const message = emailStepMessage(origin, token, action);
  const challengeId = await openChallenge(q, userId, "email-link", action, scope, hashLinkToken(token), "email", now);
  return { challengeId, message };
}

export async function acceptEmailLink(q: Q, userId: string, token: string, now = Date.now()): Promise<StepOk | StepFail> {
  if (!TOKEN_RE.test(token)) return { ok: false, message: STEP_UP_BAD };
  const hash = hashLinkToken(token);
  const found = await q<{ id: string; action: string; scope: string; used_at: string | null; expires_at: string }>(
    `select id, action, scope, used_at, expires_at from shop_mfa_challenge
      where user_id = $1 and kind = 'email-link' and challenge = $2
      order by created_at desc limit 1`,
    [userId, hash],
  );
  const row = found[0];
  if (!row) return { ok: false, message: STEP_UP_BAD };
  if (row.used_at) return { ok: false, message: STEP_UP_USED };
  if (at(row.expires_at) <= now) return { ok: false, message: STEP_UP_EXPIRED };
  const taken = await q(
    `update shop_mfa_challenge set used_at = $2 where id = $1 and used_at is null returning id`,
    [row.id, new Date(now).toISOString()],
  );
  if (!taken.length) return { ok: false, message: STEP_UP_USED };
  const grantId = await insertGrant(q, userId, row.action, row.scope, "email", row.id, now);
  return { ok: true, grantId, method: "email" };
}

export async function grantForChallenge(q: Q, userId: string, challengeId: string, now = Date.now()): Promise<string | null> {
  const rows = await q<{ id: string; expires_at: string; used_at: string | null }>(
    `select id, expires_at, used_at from shop_mfa_step
      where user_id = $1 and challenge_id = $2
      order by created_at desc limit 1`,
    [userId, challengeId],
  );
  const row = rows[0];
  if (!row || row.used_at || at(row.expires_at) <= now) return null;
  return row.id;
}

export async function finishTotpStep(
  q: Q,
  userId: string,
  action: string,
  scope: string,
  code: string,
  now = Date.now(),
): Promise<StepOk | StepFail> {
  try {
    actionLabel(action);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : STEP_UP_GRANT };
  }
  const scopeClean = cleanScope(scope);
  const rows = await listMethods(q, userId, now);
  try {
    chooseMethod(rows, "totp");
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : STEP_UP_METHOD };
  }
  const mfa = await q<{ secret: string; enabled: boolean; fails: number; locked_until: string | null }>(
    `select secret, enabled, fails, locked_until from shop_mfa where user_id = $1`,
    [userId],
  );
  const row = mfa[0];
  if (!row?.enabled || !row.secret) return { ok: false, message: STEP_UP_METHOD };
  if (at(row.locked_until) > now) return { ok: false, message: STEP_UP_LOCK };
  if (!(await totpOk(row.secret, code, now))) {
    const fails = Number(row.fails || 0) + 1;
    const lock = fails >= LOCK_AFTER ? new Date(now + LOCK_MS).toISOString() : null;
    await q(`update shop_mfa set fails = $2, locked_until = $3 where user_id = $1`, [userId, fails, lock]);
    return { ok: false, message: lock ? STEP_UP_LOCK : STEP_UP_BAD };
  }
  await q(`update shop_mfa set fails = 0, locked_until = null where user_id = $1`, [userId]);
  await clearMethodFail(q, userId, "totp");
  const grantId = await insertGrant(q, userId, action, scopeClean, "totp", "", now);
  return { ok: true, grantId, method: "totp" };
}

export async function finishPasskeyStep(
  q: Q,
  userId: string,
  challengeId: string,
  credentialId: string,
  counter: number,
  now = Date.now(),
): Promise<StepOk | StepFail> {
  const taken = await takeChallenge(q, userId, challengeId, "passkey-auth", now);
  if ("ok" in taken) return taken;
  const keys = await passkeysFor(q, userId);
  const key = keys.find((item) => item.id === credentialId);
  if (!key) return noteMethodFail(q, userId, "passkey", now);
  if (counter < key.counter) return noteMethodFail(q, userId, "passkey", now);
  await bumpPasskeyCounter(q, credentialId, counter);
  await clearMethodFail(q, userId, "passkey");
  const grantId = await insertGrant(q, userId, taken.action, taken.scope, "passkey", challengeId, now);
  return { ok: true, grantId, method: "passkey" };
}

export async function consumeStepGrant(
  q: Q,
  userId: string,
  action: string,
  scope: string,
  grantId: string,
  now = Date.now(),
): Promise<{ ok: true } | StepFail> {
  if (!(action in MAJOR_ACTIONS) && action !== ENROLL_EMAIL_ACTION) return { ok: false, message: STEP_UP_GRANT };
  const scopeClean = cleanScope(scope);
  const id = String(grantId ?? "").trim();
  if (!id) return { ok: false, message: STEP_UP_GRANT };
  const taken = await q(
    `update shop_mfa_step set used_at = $5
      where id = $1 and user_id = $2 and action = $3 and scope = $4 and used_at is null and expires_at > $5
      returning id`,
    [id, userId, action, scopeClean, new Date(now).toISOString()],
  );
  if (taken.length) return { ok: true };
  const rows = await q<{ used_at: string | null; expires_at: string; action: string; scope: string }>(
    `select used_at, expires_at, action, scope from shop_mfa_step where id = $1 and user_id = $2`,
    [id, userId],
  );
  const row = rows[0];
  if (!row) return { ok: false, message: STEP_UP_GRANT };
  if (row.action !== action || row.scope !== scopeClean) return { ok: false, message: STEP_UP_GRANT };
  if (row.used_at) return { ok: false, message: STEP_UP_USED };
  return { ok: false, message: STEP_UP_EXPIRED };
}

export async function authorizeHeldAction(
  q: Q,
  userId: string,
  action: MajorAction,
  scope: string,
  grantId: string,
  now = Date.now(),
): Promise<{ ok: true } | StepFail> {
  const spec = MAJOR_ACTIONS[action];
  if (!("hold" in spec) || !spec.hold) return consumeStepGrant(q, userId, action, scope, grantId, now);
  const scopeClean = cleanScope(scope);
  const held = await q<{ expires_at: string }>(
    `select expires_at from shop_mfa_hold where user_id = $1 and action = $2 and scope = $3`,
    [userId, action, scopeClean],
  );
  if (at(held[0]?.expires_at) > now) return { ok: true };
  const consumed = await consumeStepGrant(q, userId, action, scopeClean, grantId, now);
  if (!consumed.ok) return consumed;
  await q(
    `insert into shop_mfa_hold (user_id, action, scope, expires_at) values ($1, $2, $3, $4)
     on conflict (user_id, action, scope) do update set expires_at = excluded.expires_at`,
    [userId, action, scopeClean, new Date(now + HOLD_MS).toISOString()],
  );
  return { ok: true };
}

export async function completeEmailEnroll(
  q: Q,
  userId: string,
  grantId: string,
  makeDefault: boolean,
  now = Date.now(),
): Promise<{ ok: true } | StepFail> {
  const consumed = await consumeStepGrant(q, userId, ENROLL_EMAIL_ACTION, "", grantId, now);
  if (!consumed.ok) return consumed;
  await enrollMethod(q, userId, "email", makeDefault);
  return { ok: true };
}

export async function requireMajorStepUp(
  q: Q,
  userId: string,
  action: MajorAction,
  grantId: string,
  env: Record<string, string | undefined> = process.env,
  scope = "",
  now = Date.now(),
): Promise<void> {
  if (!stepUpRequired(env)) return;
  const spec = MAJOR_ACTIONS[action];
  const result = "hold" in spec && spec.hold
    ? await authorizeHeldAction(q, userId, action, scope, grantId, now)
    : await consumeStepGrant(q, userId, action, scope, grantId, now);
  if (!result.ok) throw new Error(result.message);
}

export type MajorProof = {
  method: MfaMethod;
  spent: true;
  action: MajorAction;
  committed: true;
};

const PROOF_LABEL: Record<MfaMethod, string> = {
  passkey: "Confirmed with passkey",
  totp: "Confirmed with authenticator",
  email: "Confirmed with secure email",
};

/** A confirmation sentence only when the server spent a grant and committed the change. */
export function majorProofText(proof: {
  method?: unknown;
  spent?: unknown;
  action?: unknown;
  committed?: unknown;
} | null | undefined): string | null {
  if (!proof || proof.spent !== true || proof.committed !== true) return null;
  if (typeof proof.action !== "string" || !(proof.action in MAJOR_ACTIONS)) return null;
  if (proof.method !== "passkey" && proof.method !== "email" && proof.method !== "totp") return null;
  return PROOF_LABEL[proof.method];
}

/** Business text, plus the method sentence when a real grant was required. */
export function majorCommitNote(
  grant: string | null | undefined,
  proof: { method?: unknown; spent?: unknown; action?: unknown; committed?: unknown } | null | undefined,
  business: string,
): { ok: true; text: string } | { ok: false; text: string } {
  if (!String(grant ?? "").trim()) return { ok: true, text: business };
  const line = majorProofText(proof);
  if (!line) return { ok: false, text: "That confirmation did not finish. Nothing was changed." };
  return { ok: true, text: business ? `${business} ${line}` : line };
}

function asMethod(value: unknown): MfaMethod | null {
  if (value === "passkey" || value === "email" || value === "totp") return value;
  return null;
}

async function liveHoldMethod(q: Q, userId: string, action: MajorAction, scope: string, now: number): Promise<MfaMethod | null> {
  const spec = MAJOR_ACTIONS[action];
  if (!("hold" in spec) || !spec.hold) return null;
  const held = await q<{ expires_at: string }>(
    `select expires_at from shop_mfa_hold where user_id = $1 and action = $2 and scope = $3`,
    [userId, action, scope],
  );
  if (at(held[0]?.expires_at) <= now) return null;
  const prior = await q<{ method: string }>(
    `select method from shop_mfa_step
      where user_id = $1 and action = $2 and scope = $3 and used_at is not null
      order by used_at desc limit 1`,
    [userId, action, scope],
  );
  return asMethod(prior[0]?.method);
}

/** Refuse an empty, used, or mismatched grant without spending it. A live workbook hold may pass. */
export async function assertMajorGrantReady(
  q: Q,
  userId: string,
  action: MajorAction,
  grantId: string,
  env: Record<string, string | undefined> = process.env,
  scope = "",
  now = Date.now(),
): Promise<void> {
  if (!stepUpRequired(env)) return;
  const scopeClean = cleanScope(scope);
  if (await liveHoldMethod(q, userId, action, scopeClean, now)) return;
  const id = String(grantId ?? "").trim();
  if (!id) throw new Error(STEP_UP_GRANT);
  const rows = await q<{ used_at: string | null; expires_at: string; action: string; scope: string }>(
    `select used_at, expires_at, action, scope from shop_mfa_step where id = $1 and user_id = $2`,
    [id, userId],
  );
  const row = rows[0];
  if (!row || row.action !== action || row.scope !== scopeClean) throw new Error(STEP_UP_GRANT);
  if (row.used_at) throw new Error(STEP_UP_USED);
  if (at(row.expires_at) <= now) throw new Error(STEP_UP_EXPIRED);
}

/**
 * Spend the one-time grant, then run the change on the same query.
 * The caller wraps both in one transaction so a failed change gives the grant back.
 */
export async function commitMajorStep<T>(
  q: Q,
  userId: string,
  action: MajorAction,
  grantId: string,
  env: Record<string, string | undefined>,
  scope: string,
  mutate: () => Promise<T>,
  now = Date.now(),
): Promise<{ value: T; proof: MajorProof | null }> {
  if (!stepUpRequired(env)) return { value: await mutate(), proof: null };
  const scopeClean = cleanScope(scope);
  let method = await liveHoldMethod(q, userId, action, scopeClean, now);
  if (!method) {
    const id = String(grantId ?? "").trim();
    if (!id) throw new Error(STEP_UP_GRANT);
    const taken = await q<{ method: string }>(
      `update shop_mfa_step set used_at = $5
        where id = $1 and user_id = $2 and action = $3 and scope = $4 and used_at is null and expires_at > $5
        returning method`,
      [id, userId, action, scopeClean, new Date(now).toISOString()],
    );
    method = asMethod(taken[0]?.method);
    if (!method) {
      const failed = await consumeStepGrant(q, userId, action, scopeClean, id, now);
      throw new Error(!failed.ok ? failed.message : STEP_UP_GRANT);
    }
    const spec = MAJOR_ACTIONS[action];
    if ("hold" in spec && spec.hold) {
      await q(
        `insert into shop_mfa_hold (user_id, action, scope, expires_at) values ($1, $2, $3, $4)
         on conflict (user_id, action, scope) do update set expires_at = excluded.expires_at`,
        [userId, action, scopeClean, new Date(now + HOLD_MS).toISOString()],
      );
    }
  }
  const value = await mutate();
  return { value, proof: { method, spent: true, action, committed: true } };
}
