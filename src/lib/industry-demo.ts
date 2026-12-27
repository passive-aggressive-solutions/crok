/** Server entry for the public demo signup and the signed-in days remaining. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";

export const startIndustryDemo = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        industryId: z.string().max(80),
        name: z.string().max(80),
        email: z.string().max(320),
        password: z.string().max(256),
        confirmPassword: z.string().max(256),
        turnstileToken: z.string().max(2048).optional(),
        wantsContact: z.boolean().optional(),
        // The real limit (1000 characters of plain text) is applied after line breaks are normalized.
        message: z.string().max(2000).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { getSql, withTransaction } = await import("@/lib/db");
    const { beginIndustryDemo } = await import("@/lib/industry-demo/signup.ts");
    const { verifyDemoTurnstile } = await import("@/lib/industry-demo/turnstile.ts");
    const { hashPassword } = await import("better-auth/crypto");
    const { sendSystemMail } = await import("@/lib/system-mail.server.ts");
    const { clientIp } = await import("@/lib/demo/demo-core.ts");
    const { currentSocketAddress } = await import("@/lib/client-peer.ts");
    const { linkBase } = await import("@/lib/auth/reset-core.ts");
    const { SHOP_ORIGINS } = await import("@/lib/shop.ts");
    const { getRequest } = await import("@tanstack/react-start/server");
    let request: Request | null = null;
    try {
      request = getRequest();
    } catch {
      request = null;
    }
    const origin = request ? new URL(request.url).origin : null;
    const captcha = await verifyDemoTurnstile({
      env: process.env,
      token: data.turnstileToken ?? "",
      ip: clientIp(request?.headers, currentSocketAddress()),
    });
    if (!captcha.ok) return captcha;
    await getSql();
    return withTransaction((tx) =>
      beginIndustryDemo(
        {
          q: (text, params) => tx.query(text, params),
          now: new Date(),
          ip: clientIp(request?.headers, currentSocketAddress()),
          linkBase: linkBase(process.env, origin, SHOP_ORIGINS) ?? "",
          hashPassword,
          sendMail: async (to, subject, text) => {
            await sendSystemMail("system", { to, subject, text }, { logTag: "crok-demo-signup" });
          },
        },
        data,
      ),
    );
  });

/** Public widget key for the home-page demo form. No account data. Null when the check is off. */
export const getIndustryDemoCaptcha = createServerFn({ method: "GET" }).handler(async () => {
  const { demoTurnstileSiteKey } = await import("@/lib/industry-demo/turnstile.ts");
  return { siteKey: demoTurnstileSiteKey(process.env) };
});

export const getIndustryDemoStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { getSql } = await import("@/lib/db");
    const { industryDemoForUser } = await import("@/lib/industry-demo/signup.ts");
    const sql = await getSql();
    try {
      return await industryDemoForUser((text, params) => sql.query(text, params), context.userId, new Date());
    } catch {
      return null;
    }
  });
