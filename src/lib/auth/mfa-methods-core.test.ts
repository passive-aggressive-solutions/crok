import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sectionRemoveReady } from "../estimate-sections-core.ts";
import { totpCode } from "../totp.ts";
import {
  EMAIL_NEEDS_HTTPS,
  EMAIL_PLAINTEXT,
  ENROLL_EMAIL_ACTION,
  beginMajorStepUpInput,
  finishTotpMajorStepInput,
  majorStepDecision,
  majorStepFailureNote,
  majorStepFailureResult,
  MAJOR_ACTIONS,
  SMS_FORBIDDEN,
  STEP_UP_BAD,
  STEP_UP_EXPIRED,
  STEP_UP_GRANT,
  STEP_UP_METHOD,
  STEP_UP_NONE,
  STEP_UP_USED,
  acceptEmailLink,
  authorizeHeldAction,
  beginEmailLink,
  chooseMethod,
  fallbackMethod,
  completeEmailEnroll,
  consumeStepGrant,
  emailStepMessage,
  enrollMethod,
  finishPasskeyStep,
  finishTotpStep,
  hashLinkToken,
  listMethods,
  openChallenge,
  parseMethod,
  recordTotpMethod,
  requireMajorStepUp,
  savePasskey,
  setDefaultMethod,
  stepUpRequired,
} from "./mfa-methods-core.ts";

const SECRET = "JBSWY3DPEHPK3PXP";
const ORIGIN = "https://shop.example";

async function db() {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const q = async <T>(text: string, params?: unknown[]) => (await pg.query<T>(text, params)).rows;
  await pg.exec(`
    create table shop_mfa (
      user_id text primary key,
      secret text not null,
      enabled boolean not null default false,
      fails int not null default 0,
      locked_until timestamptz,
      enrolled_at timestamptz,
      updated_at timestamptz not null default now()
    );
  `);
  await pg.exec(readFileSync(join(import.meta.dirname, "..", "..", "..", "migrations", "0185_mfa_methods.sql"), "utf8"));
  return q;
}

describe("step-up methods", () => {
  it("rejects SMS and a code written in email, and keeps the link on https", () => {
    assert.throws(() => parseMethod("sms"), new Error(SMS_FORBIDDEN));
    assert.throws(() => parseMethod("email-otp"), new Error(SMS_FORBIDDEN));
    assert.equal(parseMethod("passkey"), "passkey");
    assert.throws(() => emailStepMessage("http://shop.example", "a".repeat(43), "catalog.purge"), new Error(EMAIL_NEEDS_HTTPS));
    const token = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
    assert.equal(token.length, 43);
    const message = emailStepMessage(ORIGIN, token, "catalog.purge");
    assert.equal(message.subject.includes(token), false);
    assert.equal(message.text.includes("https://shop.example/mfa?link=" + token), true);
    assert.equal(message.text.split(message.url).join(" ").includes(token), false);
    assert.equal(/\b\d{6}\b/.test(message.subject), false);
    assert.equal(/\b\d{6}\b/.test(message.text.split(message.url).join(" ")), false);
    assert.throws(() => emailStepMessage(ORIGIN, "123456", "catalog.purge"), new Error(EMAIL_PLAINTEXT));
  });

  it("uses the default method and falls back only to an enrolled method", async () => {
    const q = await db();
    await enrollMethod(q, "ada", "totp", false);
    await enrollMethod(q, "ada", "passkey", true);
    const rows = await listMethods(q, "ada");
    assert.deepEqual(chooseMethod(rows), { method: "passkey", fallbacks: ["totp"] });
    assert.deepEqual(chooseMethod(rows, "totp").method, "totp");
    assert.throws(() => chooseMethod(rows, "email"), new Error(STEP_UP_METHOD));
    assert.throws(() => chooseMethod(rows, "sms"), new Error(SMS_FORBIDDEN));
    assert.throws(() => chooseMethod([], undefined), new Error(STEP_UP_NONE));
    const unmarked = [
      { method: "totp" as const, isDefault: false, locked: false },
      { method: "passkey" as const, isDefault: false, locked: false },
    ];
    assert.equal(fallbackMethod(unmarked), "totp");
    assert.equal(chooseMethod(unmarked).method, "totp");
    assert.deepEqual(chooseMethod(unmarked, "passkey"), { method: "passkey", fallbacks: ["totp"] });
    assert.equal(fallbackMethod([undefined as unknown as { method: "totp"; isDefault: boolean; locked: boolean }, unmarked[1]]), "passkey");
    await assert.rejects(setDefaultMethod(q, "ada", "email"), new Error(STEP_UP_METHOD));
    await setDefaultMethod(q, "ada", "totp");
    assert.equal((await listMethods(q, "ada")).find((row) => row.isDefault)?.method, "totp");
  });

  it("records an existing authenticator as the default until a passkey replaces it", async () => {
    const q = await db();
    await recordTotpMethod(q, "ada");
    assert.equal((await listMethods(q, "ada")).find((row) => row.isDefault)?.method, "totp");
    await savePasskey(q, "ada", { id: "cred", publicKey: "pk", counter: 0, transports: "internal" }, true);
    const rows = await listMethods(q, "ada");
    assert.equal(rows.find((row) => row.isDefault)?.method, "passkey");
    assert.equal(rows.some((row) => row.method === "totp"), true);
  });

  it("issues one totp grant and will not spend it on a different action", async () => {
    const q = await db();
    await q(`insert into shop_mfa (user_id, secret, enabled) values ('ada', $1, true)`, [SECRET]);
    await recordTotpMethod(q, "ada");
    const bad = await finishTotpStep(q, "ada", "catalog.purge", "Widgets", "000000");
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.message, STEP_UP_BAD);
    const code = await totpCode(SECRET);
    const ok = await finishTotpStep(q, "ada", "catalog.purge", "Widgets", code);
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    const wrong = await consumeStepGrant(q, "ada", "people.remove", "example.com", ok.grantId);
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.equal(wrong.message, STEP_UP_GRANT);
    assert.deepEqual(await consumeStepGrant(q, "ada", "catalog.purge", "Widgets", ok.grantId), { ok: true });
    const again = await consumeStepGrant(q, "ada", "catalog.purge", "Widgets", ok.grantId);
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.message, STEP_UP_USED);
  });

  it("sends a hashed single-use https link and enrolls email from that grant", async () => {
    const q = await db();
    const begun = await beginEmailLink(q, "ada", ENROLL_EMAIL_ACTION, "", ORIGIN);
    assert.equal(begun.message.url.startsWith("https://shop.example/mfa?link="), true);
    const token = new URL(begun.message.url).searchParams.get("link") ?? "";
    const stored = await q<{ challenge: string }>(`select challenge from shop_mfa_challenge where id = $1`, [begun.challengeId]);
    assert.equal(stored[0]?.challenge, hashLinkToken(token));
    assert.equal(stored[0]?.challenge === token, false);
    const accepted = await acceptEmailLink(q, "ada", token);
    assert.equal(accepted.ok, true);
    const replay = await acceptEmailLink(q, "ada", token);
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.message, STEP_UP_USED);
    if (!accepted.ok) return;
    assert.deepEqual(await completeEmailEnroll(q, "ada", accepted.grantId, true), { ok: true });
    assert.equal((await listMethods(q, "ada")).find((row) => row.isDefault)?.method, "email");
    const other = await acceptEmailLink(q, "bee", token);
    assert.equal(other.ok, false);
  });

  it("expires an unused email link", async () => {
    const q = await db();
    const begun = await beginEmailLink(q, "ada", "company.restore", "upload", ORIGIN, Date.now() - 11 * 60 * 1000);
    const token = new URL(begun.message.url).searchParams.get("link") ?? "";
    const late = await acceptEmailLink(q, "ada", token);
    assert.equal(late.ok, false);
    if (!late.ok) assert.equal(late.message, STEP_UP_EXPIRED);
  });

  it("holds a workbook import so later chunks do not ask again, and a different batch does", async () => {
    const q = await db();
    await q(`insert into shop_mfa (user_id, secret, enabled) values ('ada', $1, true)`, [SECRET]);
    await recordTotpMethod(q, "ada");
    const first = await finishTotpStep(q, "ada", "workbook.import", "9", await totpCode(SECRET));
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.deepEqual(await authorizeHeldAction(q, "ada", "workbook.import", "9", first.grantId), { ok: true });
    assert.deepEqual(await authorizeHeldAction(q, "ada", "workbook.import", "9", ""), { ok: true });
    const other = await authorizeHeldAction(q, "ada", "workbook.import", "10", first.grantId);
    assert.equal(other.ok, false);
    if (!other.ok) assert.equal(other.message, STEP_UP_GRANT);
  });

  it("skips the gate only where login MFA is already skipped", async () => {
    const q = await db();
    assert.equal(stepUpRequired({ CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" }), false);
    assert.equal(stepUpRequired({ VITE_AUTH_ENABLED: "false", CROK_AUTH_MODE: "local" }), false);
    assert.equal(stepUpRequired({ CROK_AUTH_MODE: "broker" }), false);
    assert.equal(stepUpRequired({ CROK_AUTH_MODE: "local" }), true);
    await requireMajorStepUp(q, "ada", "people.remove", "", { CROK_DEMO_MODE: "1" }, "example.com");
    await assert.rejects(
      requireMajorStepUp(q, "ada", "people.remove", "", { CROK_AUTH_MODE: "local" }, "example.com"),
      new Error(STEP_UP_GRANT),
    );
  });

  it("turns a verified passkey ceremony into one grant", async () => {
    const q = await db();
    await savePasskey(q, "ada", { id: "cred", publicKey: "pk", counter: 1, transports: "internal" }, true);
    const challengeId = await openChallenge(q, "ada", "passkey-auth", "people.remove", "example.com", "nonce", "passkey");
    const ok = await finishPasskeyStep(q, "ada", challengeId, "cred", 2);
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.deepEqual(await consumeStepGrant(q, "ada", "people.remove", "example.com", ok.grantId), { ok: true });
    const bad = await finishPasskeyStep(q, "ada", challengeId, "cred", 3);
    assert.equal(bad.ok, false);
  });

  it("wires the highest-risk actions through the same gate", () => {
    const root = join(import.meta.dirname, "..", "..", "..");
    const read = (rel: string) => readFileSync(join(root, rel), "utf8");
    const catalogs = read("src/lib/shop-catalogs.ts");
    assert.equal(catalogs.match(/commitMajorStep\(/g)?.length, 5);
    assert.match(catalogs, /"catalog.purge"/);
    assert.match(catalogs, /"catalog.purge-unused"/);
    assert.match(catalogs, /confirmAccountPassword\(/);
    const archive = read("src/lib/company-archive.ts");
    for (const action of ["company.export", "company.restore", "company.reset"] as const) {
      assert.match(archive, new RegExp(action.replace(".", "\\.")));
    }
    assert.match(read("src/routes/api/company-export.ts"), /company\.restore/);
    assert.match(read("src/lib/remove-people.ts"), /people\.remove/);
    assert.match(read("src/lib/estimating-workbook.ts"), /workbook\.import/);
    assert.match(read("src/lib/estimating-workbook.ts"), /workbook\.history/);
    assert.equal("workbook.history" in MAJOR_ACTIONS, true);
    const methods = read("src/lib/mfa-methods.ts");
    assert.match(methods, /beginMajorStepUpInput\.parse/);
    assert.match(methods, /finishTotpMajorStepInput\.parse/);
    assert.doesNotMatch(methods, /const actionName = z\.enum\(/);
    const sectionRemove = read("src/lib/estimate-section-remove.ts");
    assert.match(sectionRemove, /"section.remove"/);
    assert.ok(sectionRemove.indexOf("confirmName") < sectionRemove.indexOf("commitMajorStep("));
    assert.ok(sectionRemove.indexOf("commitMajorStep(") < sectionRemove.indexOf("delete from estimate_sections"));
    assert.equal(MAJOR_ACTIONS["workbook.import"].hold, true);
    assert.match(read("src/routes/me.settings.tsx"), /MfaMethodsPanel/);
    assert.match(read("src/routes/mfa.tsx"), /offerOpen/);
    assert.doesNotMatch(read("src/lib/auth/mfa-pass-core.ts"), /delete from shop_mfa_ok where user_id = \$1 or expires_at/);
  });

  it("accepts every major action on the step-up request", () => {
    const scope = "synthetic-scope";
    for (const action of Object.keys(MAJOR_ACTIONS)) {
      assert.equal(beginMajorStepUpInput.parse({ action, scope, method: "passkey" }).action, action);
      assert.equal(finishTotpMajorStepInput.parse({ action, scope, code: "123456" }).action, action);
    }
    for (const action of ["section.remove", "passkey.reset", "parts.merge"] as const) {
      assert.equal(beginMajorStepUpInput.parse({ action, scope }).action, action);
      assert.equal(finishTotpMajorStepInput.parse({ action, scope, code: "123456" }).action, action);
    }
    assert.throws(() => beginMajorStepUpInput.parse({ action: "nope", scope }), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.trimStart().startsWith("[") || err.message.trimStart().startsWith("{"), true);
      assert.equal(majorStepFailureNote(err), "That confirmation could not start. Try again.");
      assert.equal(majorStepFailureNote(err).includes("invalid_value"), false);
      return true;
    });
    assert.throws(() => beginMajorStepUpInput.parse({ action: ENROLL_EMAIL_ACTION, scope }));
    assert.throws(() => finishTotpMajorStepInput.parse({ action: ENROLL_EMAIL_ACTION, scope, code: "123456" }));
    for (const action of ["accounting.import", "files.purge", "directory.import", "shared.import"] as const) {
      assert.equal(action in MAJOR_ACTIONS, true);
      assert.equal(beginMajorStepUpInput.parse({ action, scope }).action, action);
      assert.equal(finishTotpMajorStepInput.parse({ action, scope, code: "123456" }).action, action);
    }
    const src = readFileSync(join(import.meta.dirname, "..", "mfa-methods.ts"), "utf8");
    const begin = src.slice(src.indexOf("export const beginMajorStepUp"), src.indexOf("export const finishTotpMajorStep"));
    const totp = src.slice(src.indexOf("export const finishTotpMajorStep"), src.indexOf("export const finishPasskeyMajorStep"));
    assert.match(begin, /beginMajorStepUpInput\.parse/);
    assert.match(totp, /finishTotpMajorStepInput\.parse/);
    assert.doesNotMatch(src, /z\.enum\(\s*\[/);
  });

  it("does not show a validation dump, and a missing step-up flag does not grant remove", () => {
    const dump = '[{"code":"invalid_value","path":["action"],"message":"Invalid option: expected one of catalog.purge"}]';
    assert.equal(majorStepFailureNote(new Error(dump)), "That confirmation could not start. Try again.");
    assert.equal(majorStepFailureNote(new Error('  {"code":"invalid_value"}')), "That confirmation could not start. Try again.");
    assert.equal(dump.includes("invalid_value"), true);
    assert.equal(majorStepFailureNote(new Error(dump)).includes("invalid_value"), false);
    const human = "Enroll a passkey, a secure email link, or an authenticator before this. Nothing was changed.";
    assert.equal(majorStepFailureNote(new Error(human)), human);
    assert.equal(
      majorStepFailureNote(new Error("A passkey was not offered. Use the authenticator instead.")),
      "A passkey was not offered. Use the authenticator instead.",
    );
    assert.equal(majorStepFailureNote(new Error("Open the secure link in the email. This page waits here. The message has no code to type.")), "Open the secure link in the email. This page waits here. The message has no code to type.");
    const failed = majorStepFailureResult(new Error(dump));
    assert.equal(failed.grant, null);
    assert.equal(failed.done, false);
    assert.equal(failed.note.includes("["), false);

    const missing = majorStepDecision({ loaded: true, failed: false });
    const emptyPayload = majorStepDecision({ loaded: true, failed: false, required: undefined });
    const queryFailed = majorStepDecision({ loaded: false, failed: true, required: true });
    for (const decision of [missing, emptyPayload, queryFailed]) {
      assert.equal(decision.grant, null);
      assert.equal(decision.confirmed, false);
      assert.equal(decision.prompt, false);
      assert.equal(sectionRemoveReady({ planOk: true, nameOk: true, pending: false, needsStep: true, grant: decision.grant }), false);
    }
    const off = majorStepDecision({ loaded: true, failed: false, required: false });
    assert.deepEqual(off, { grant: "", prompt: false, confirmed: true });
    assert.equal(sectionRemoveReady({ planOk: true, nameOk: true, pending: false, needsStep: true, grant: off.grant }), true);
    const asking = majorStepDecision({ loaded: true, failed: false, required: true });
    assert.deepEqual(asking, { grant: null, prompt: true, confirmed: false });
    assert.equal(sectionRemoveReady({ planOk: true, nameOk: true, pending: false, needsStep: true, grant: asking.grant }), false);
    const again = majorStepDecision({ loaded: true, failed: false, required: true });
    assert.equal(again.prompt, true);
    assert.equal(again.grant, null);
    assert.equal(sectionRemoveReady({ planOk: true, nameOk: true, pending: false, needsStep: true, grant: failed.grant }), false);
    assert.equal(sectionRemoveReady({ planOk: true, nameOk: true, pending: false, needsStep: false, grant: null }), true);
    assert.equal(sectionRemoveReady({ planOk: true, nameOk: true, pending: false, needsStep: true, grant: "grant-1" }), true);

    const root = join(import.meta.dirname, "..", "..", "..");
    const step = readFileSync(join(root, "src/components/major-step-up.tsx"), "utf8");
    const tabs = readFileSync(join(root, "src/components/section-tabs.tsx"), "utf8");
    assert.match(step, /majorStepDecision\(/);
    assert.match(step, /majorStepFailureResult\(/);
    assert.doesNotMatch(step, /!status\.data\.required/);
    assert.doesNotMatch(step, /onGrantRef\.current\(""\)/);
    assert.doesNotMatch(step, /Sign-in method confirmed/);
    assert.doesNotMatch(step, /Confirmed with passkey/);
    assert.match(tabs, /useState<string \| null>\(null\)/);
    assert.match(tabs, /sectionRemoveReady\(/);
    assert.match(tabs, /removing != null/);
    assert.match(tabs, /key=\{removing\}/);
    assert.match(tabs, /action="section\.remove"/);
  });
});
