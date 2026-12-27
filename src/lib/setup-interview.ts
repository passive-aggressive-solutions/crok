/** Public server functions for the installer setup interview (/setup). Gated by one-time token. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

async function req(): Promise<Request | null> {
  const { getRequest } = await import("@tanstack/react-start/server");
  try {
    return getRequest();
  } catch {
    return null;
  }
}

const Token = z.object({ token: z.string().max(128) });

export const getSetupInterview = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => Token.parse(i))
  .handler(async ({ data }) => {
    const { getSetupStatus } = await import("@/lib/setup-interview.server");
    return getSetupStatus(data.token, await req());
  });

const passkeyCredential = z.custom<import("@simplewebauthn/server").RegistrationResponseJSON>(
  (value) => Boolean(value) && typeof value === "object" && JSON.stringify(value).length < 16_000,
  "That passkey response was not accepted.",
);

/**
 * Owner step. A passwordless owner (passwordless: true) is created with no password, then the
 * same step saves the owner passkey: passkey.step "begin" returns WebAuthn registration options,
 * and "finish" verifies and saves the passkey. All of it stays behind the one-time setup token.
 */
export const submitSetupOwner = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) =>
    Token.extend({
      email: z.string().max(320),
      name: z.string().max(120),
      password: z.string().max(256),
      confirmPassword: z.string().max(256),
      passwordless: z.boolean().optional(),
      passkey: z
        .union([
          z.object({ step: z.literal("begin") }),
          z.object({ step: z.literal("finish"), challengeId: z.string().min(8).max(80), response: passkeyCredential }),
        ])
        .optional(),
    }).parse(i),
  )
  .handler(async ({ data }) => {
    const server = await import("@/lib/setup-interview.server");
    if (data.passkey?.step === "begin") {
      const r = await server.beginOwnerPasskey(data.token, await req());
      return r.ok ? { ok: true as const, challengeId: r.challengeId, options: JSON.stringify(r.options) } : r;
    }
    if (data.passkey?.step === "finish") {
      return server.finishOwnerPasskey(data.token, data.passkey.challengeId, data.passkey.response, await req());
    }
    return server.submitOwner(data.token, data, await req());
  });

export const submitSetupCompany = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => Token.extend({ companyName: z.string().max(120) }).parse(i))
  .handler(async ({ data }) => {
    const { submitCompany } = await import("@/lib/setup-interview.server");
    return submitCompany(data.token, data.companyName, await req());
  });

export const submitSetupMail = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) =>
    Token.extend({
      skip: z.boolean().optional(),
      preset: z.string().max(40).optional(),
      host: z.string().max(253).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      username: z.string().max(320).optional(),
      password: z.string().max(1024).optional(),
      fromAddress: z.string().max(320).optional(),
    }).parse(i),
  )
  .handler(async ({ data }) => {
    const { submitMail } = await import("@/lib/setup-interview.server");
    const { token, ...rest } = data;
    return submitMail(token, rest, await req());
  });

export const testSetupMail = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => Token.extend({ to: z.string().email().max(320) }).parse(i))
  .handler(async ({ data }) => {
    const { testMail } = await import("@/lib/setup-interview.server");
    return testMail(data.token, data.to, await req());
  });

export const finishSetupInterview = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => Token.parse(i))
  .handler(async ({ data }) => {
    const { finishSetup } = await import("@/lib/setup-interview.server");
    return finishSetup(data.token, await req());
  });
