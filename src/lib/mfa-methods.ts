/**
 * Enroll a passkey or a secure email link, pick the default, and mint a
 * step-up grant for a major delete, import, or restore.
 */
import { createServerFn } from "@tanstack/react-start";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  ENROLL_EMAIL_ACTION,
  actionLabel,
  answerOffer,
  beginEmailLink,
  chooseMethod,
  fallbackMethod,
  completeEmailEnroll,
  finishPasskeyStep,
  finishTotpStep,
  grantForChallenge,
  listMethods,
  offerAnswered,
  openChallenge,
  parseMethod,
  passkeysFor,
  peekChallenge,
  savePasskey,
  setDefaultMethod,
  stepUpRequired,
  takeChallenge,
  beginMajorStepUpInput,
  finishTotpMajorStepInput,
  MAJOR_ACTIONS,
  type MajorAction,
  type Q,
} from "@/lib/auth/mfa-methods-core";
import { getSql } from "@/lib/db";
import { publicOrigin } from "@/lib/public-origin";

const credential = z.custom<RegistrationResponseJSON>(
  (value) => Boolean(value) && typeof value === "object" && JSON.stringify(value).length < 16_000,
  "That passkey response was not accepted.",
);

const assertion = z.custom<AuthenticationResponseJSON>(
  (value) => Boolean(value) && typeof value === "object" && JSON.stringify(value).length < 16_000,
  "That passkey response was not accepted.",
);

function asQ(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }): Q {
  return (text, params) => sql.query(text, params ?? []);
}

async function sqlQ() {
  const sql = await getSql();
  return { sql, q: asQ(sql) };
}

async function emailOf(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }, userId: string): Promise<string> {
  const rows = await sql.query<{ email: string }>(`select email from "user" where id = $1`, [userId]);
  return String(rows[0]?.email || "").toLowerCase();
}

async function requestOrigin(): Promise<string> {
  try {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    return getRequestUrl().origin;
  } catch {
    return publicOrigin(process.env) ?? "";
  }
}

async function party() {
  const { passkeyRelyingParty } = await import("@/lib/auth/mfa-passkey.server");
  return passkeyRelyingParty(await requestOrigin());
}

async function sendSecureLink(to: string, message: { subject: string; text: string }): Promise<void> {
  const { resolveChannel, sendSystemMail } = await import("@/lib/system-mail.server");
  const channel = await resolveChannel("system");
  if (channel.mode !== "smtp") {
    throw new Error("Secure email is not set up on this server. Use a passkey or the authenticator.");
  }
  await sendSystemMail("system", { to, subject: message.subject, text: message.text }, { immediate: true });
}

function httpsOrigin(): string {
  const origin = publicOrigin(process.env) ?? "";
  if (!origin.startsWith("https://")) {
    throw new Error("Secure email needs an https address. Use a passkey or the authenticator.");
  }
  return origin;
}

export const mfaMethodStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { q } = await sqlQ();
    let methods: Awaited<ReturnType<typeof listMethods>> = [];
    let answered = true;
    try {
      methods = await listMethods(q, context.userId);
      answered = await offerAnswered(q, context.userId);
    } catch {
      methods = [];
      answered = true;
    }
    const def = fallbackMethod(methods);
    return {
      required: stepUpRequired(process.env),
      methods: methods.map((row) => ({ method: row.method, locked: row.locked })),
      defaultMethod: def,
      offerOpen: !answered && methods.length > 0,
      actions: Object.entries(MAJOR_ACTIONS).map(([id, spec]) => ({ id, label: spec.label, kind: spec.kind })),
    };
  });

export const setMfaDefault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ method: z.string().max(32) }).parse(input))
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    const method = parseMethod(data.method);
    await setDefaultMethod(q, context.userId, method);
    const { noteChange } = await import("@/lib/changelog");
    await noteChange(context.userId, "security", `{who} set the default sign-in method to ${method}.`);
    return { ok: true as const, method };
  });

export const answerMfaOffer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ method: z.string().max(32).optional() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    if (data.method) await setDefaultMethod(q, context.userId, parseMethod(data.method));
    await answerOffer(q, context.userId);
    return { ok: true as const };
  });

export const beginPasskeyEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, q } = await sqlQ();
    const { registrationOptions } = await import("@/lib/auth/mfa-passkey.server");
    const where = await party();
    const options = await registrationOptions({
      rpID: where.rpID,
      userId: context.userId,
      email: await emailOf(sql, context.userId),
      exclude: await passkeysFor(q, context.userId),
    });
    const challengeId = await openChallenge(q, context.userId, "passkey-reg", "", "", options.challenge, "");
    return { challengeId, options };
  });

export const finishPasskeyEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ challengeId: z.string().min(8).max(80), response: credential, setDefault: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    const pending = await peekChallenge(q, context.userId, data.challengeId, "passkey-reg");
    if ("ok" in pending) throw new Error(pending.message);
    const where = await party();
    const { checkRegistration } = await import("@/lib/auth/mfa-passkey.server");
    const cred = await checkRegistration({
      response: data.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: [where.origin],
      expectedRPID: where.rpID,
    });
    const taken = await takeChallenge(q, context.userId, data.challengeId, "passkey-reg");
    if ("ok" in taken) throw new Error(taken.message);
    await savePasskey(q, context.userId, cred, data.setDefault);
    const { noteChange } = await import("@/lib/changelog");
    await noteChange(context.userId, "security", "{who} enrolled a passkey.");
    return { ok: true as const };
  });

export const beginEmailEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { sql, q } = await sqlQ();
    const to = await emailOf(sql, context.userId);
    if (!to) throw new Error("This account has no email address.");
    actionLabel(ENROLL_EMAIL_ACTION);
    const begun = await beginEmailLink(q, context.userId, ENROLL_EMAIL_ACTION, "", httpsOrigin());
    try {
      await sendSecureLink(to, begun.message);
    } catch (err) {
      await q(`delete from shop_mfa_challenge where id = $1 and user_id = $2`, [begun.challengeId, context.userId]);
      throw err;
    }
    return { challengeId: begun.challengeId };
  });

export const completeMfaEmailEnroll = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().min(8).max(80), setDefault: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    const done = await completeEmailEnroll(q, context.userId, data.grantId, data.setDefault);
    if (!done.ok) throw new Error(done.message);
    const { noteChange } = await import("@/lib/changelog");
    await noteChange(context.userId, "security", "{who} enrolled a secure email link.");
    return { ok: true as const };
  });

export const pollMfaStep = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ challengeId: z.string().min(8).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    const grantId = await grantForChallenge(q, context.userId, data.challengeId);
    return { grantId };
  });

export const beginMajorStepUp = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => beginMajorStepUpInput.parse(input))
  .handler(async ({ context, data }) => {
    const { sql, q } = await sqlQ();
    const rows = await listMethods(q, context.userId);
    const choice = chooseMethod(rows, data.method);
    if (!choice?.method) throw new Error("Enroll a passkey, a secure email link, or an authenticator before this. Nothing was changed.");
    const action = data.action as MajorAction;
    if (choice.method === "totp") {
      return { method: "totp" as const, challengeId: "", options: null, fallbacks: choice.fallbacks };
    }
    if (choice.method === "email") {
      const to = await emailOf(sql, context.userId);
      if (!to) throw new Error("This account has no email address.");
      const begun = await beginEmailLink(q, context.userId, action, data.scope, httpsOrigin());
      try {
        await sendSecureLink(to, begun.message);
      } catch (err) {
        await q(`delete from shop_mfa_challenge where id = $1 and user_id = $2`, [begun.challengeId, context.userId]);
        throw err;
      }
      return { method: "email" as const, challengeId: begun.challengeId, options: null, fallbacks: choice.fallbacks };
    }
    const keys = await passkeysFor(q, context.userId);
    if (!keys.length) throw new Error("Enroll a passkey before using it here.");
    const where = await party();
    const { authenticationOptions } = await import("@/lib/auth/mfa-passkey.server");
    const options = await authenticationOptions({ rpID: where.rpID, allow: keys });
    const challengeId = await openChallenge(q, context.userId, "passkey-auth", action, data.scope, options.challenge, "passkey");
    return {
      method: "passkey" as const,
      challengeId,
      options: {
        rpId: options.rpId,
        challenge: options.challenge,
        timeout: options.timeout,
        userVerification: options.userVerification,
        allowCredentials: options.allowCredentials ?? [],
      },
      fallbacks: choice.fallbacks,
    };
  });

export const finishTotpMajorStep = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => finishTotpMajorStepInput.parse(input))
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    const done = await finishTotpStep(q, context.userId, data.action, data.scope, data.code);
    if (!done.ok) throw new Error(done.message);
    return { grantId: done.grantId };
  });

export const finishPasskeyMajorStep = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ challengeId: z.string().min(8).max(80), response: assertion }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { q } = await sqlQ();
    const pending = await peekChallenge(q, context.userId, data.challengeId, "passkey-auth");
    if ("ok" in pending) throw new Error(pending.message);
    const keys = await passkeysFor(q, context.userId);
    const key = keys.find((item) => item.id === data.response.id);
    if (!key) throw new Error("That passkey is not on this account.");
    const where = await party();
    const { checkAuthentication } = await import("@/lib/auth/mfa-passkey.server");
    const checked = await checkAuthentication({
      response: data.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: [where.origin],
      expectedRPID: where.rpID,
      credential: key,
    });
    const done = await finishPasskeyStep(q, context.userId, data.challengeId, checked.id, checked.counter);
    if (!done.ok) throw new Error(done.message);
    return { grantId: done.grantId };
  });
