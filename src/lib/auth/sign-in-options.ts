import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { brokerEnabled } from "./auth-mode";
import { passkeySignInOffer } from "./passkey-policy-core.ts";
import { passkeyCounts } from "./passkey-policy.server.ts";
import { getSql } from "@/lib/db";

/**
 * What the login page may offer. Password is the first factor unless passkey-first sign-in is
 * open for this person (company passkey-only switch, or an account with no password).
 * A passkey, when this person has one, is the next step.
 * `broker` is true only when CROK_AUTH_MODE=broker or CROK_AUTH_BROKER=1.
 * The offer is flags only. No account data.
 */
export const getSignInOptions = createServerFn({ method: "GET" }).handler(async () => {
  return { broker: brokerEnabled(process.env) };
});

export const getPasskeyOffer = createServerFn({ method: "GET" })
  .validator((input: unknown) => z.object({ email: z.string().max(180) }).parse(input ?? {}))
  .handler(async ({ data }) => {
    const sql = await getSql();
    const counts = await passkeyCounts(sql, data.email.trim());
    return passkeySignInOffer(counts ?? { passkeys: 0, companyRequires: false });
  });
