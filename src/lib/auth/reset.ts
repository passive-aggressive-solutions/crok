/** Server functions for /reset-password and /verify-email. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";

async function req(): Promise<Request | null> {
  const { getRequest } = await import("@tanstack/react-start/server");
  try {
    return getRequest();
  } catch {
    return null;
  }
}

/** "on", "no-mail" (tell them to contact the admin) or "off". Reveals nothing about accounts. */
export const getResetStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { resetAvailability } = await import("@/lib/auth/reset.server");
  return resetAvailability();
});

export const requestReset = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => z.object({ email: z.string().max(320) }).parse(i))
  .handler(async ({ data }) => {
    const { requestPasswordReset } = await import("@/lib/auth/reset.server");
    const { RESET_REQUEST_REPLY } = await import("@/lib/auth/reset-core");
    try {
      await requestPasswordReset(data.email, await req());
    } catch (e) {
      console.error("[crok-auth] reset request failed:", (e as Error).message);
    }
    return { message: RESET_REQUEST_REPLY };
  });

export const confirmReset = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) =>
    z.object({ token: z.string().max(128), password: z.string().max(256), confirmPassword: z.string().max(256) }).parse(i),
  )
  .handler(async ({ data }) => {
    const { confirmPasswordReset } = await import("@/lib/auth/reset.server");
    return confirmPasswordReset(data.token, data.password, data.confirmPassword, await req());
  });

export const sendVerifyEmail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { requestEmailVerification } = await import("@/lib/auth/reset.server");
    return { message: await requestEmailVerification(context.userId, await req()) };
  });

export const confirmVerify = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => z.object({ token: z.string().max(128) }).parse(i))
  .handler(async ({ data }) => {
    const { confirmEmailVerification } = await import("@/lib/auth/reset.server");
    if (await confirmEmailVerification(data.token, await req())) return { ok: true };
    const { confirmIndustryDemo } = await import("@/lib/industry-demo/signup.ts");
    const { getSql, withTransaction } = await import("@/lib/db");
    await getSql();
    const { refreshOwners } = await import("@/lib/owner-store");
    const { ownerEmails } = await import("@/lib/shop");
    await refreshOwners();
    const owners = ownerEmails();
    const ok = await withTransaction((tx) =>
      confirmIndustryDemo((text, params) => tx.query(text, params), data.token, new Date(), { owners }),
    );
    if (ok) {
      // After the commit, so the demo is already open. Never throws.
      const request = await req();
      const { alertDemoLeads } = await import("@/lib/industry-demo/leads.server");
      await alertDemoLeads(request ? new URL(request.url).origin : null);
    }
    return { ok };
  });
