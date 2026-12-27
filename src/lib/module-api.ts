import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { withShopScope } from "@/lib/shop-scope";
import { createApiKey, setModuleEnabled, type ApiActor } from "@/lib/module-api-core";

async function actorFor(userId: string): Promise<ApiActor> {
  const me = await shopAccessFor(userId);
  return {
    userId,
    shopId: await shopIdFor(userId),
    role: me.role,
    isOwner: me.isOwner,
  };
}

/** Owner or Admin, after MFA step-up. The plaintext key is returned once. */
export const createEstimatingApiKey = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ grantId: z.string().max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    return withShopScope(actor.shopId, actor.userId, (tx) =>
      createApiKey((text, params) => tx.query(text, params), actor, data.grantId, process.env),
    );
  });

/** Owner or Admin, after MFA step-up. Off hides the module in that company's menu. */
export const setCompanyModule = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ moduleId: z.string().min(1).max(40), enabled: z.boolean(), grantId: z.string().max(80) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const actor = await actorFor(context.userId);
    await withShopScope(actor.shopId, actor.userId, (tx) =>
      setModuleEnabled(
        (text, params) => tx.query(text, params),
        actor,
        data.moduleId,
        data.enabled,
        data.grantId,
        process.env,
      ),
    );
    return { moduleId: data.moduleId, enabled: data.enabled, status: data.enabled ? "on" : "off" };
  });
