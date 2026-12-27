import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { shopIdFor } from "@/lib/access";
import { anythingLlmButton, shopHoldsControlled } from "@/lib/ai-docs-core";
import { aiShopQuery } from "@/lib/ai-scope";
import { LocalAiError, localAiConfig, openLocalAiSession } from "@/lib/local-ai-core";

/** AnythingLLM is configured, and this shop does not hold controlled documents. */
export const getLocalAiAvailable = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ enabled: boolean }> => {
    const cfg = localAiConfig(process.env) !== null;
    if (!cfg) return { enabled: false };
    const shopId = await shopIdFor(context.userId);
    const blocked = await shopHoldsControlled(aiShopQuery(shopId, context.userId), shopId);
    return { enabled: anythingLlmButton(true, blocked) };
  });

/** Signs the caller into AnythingLLM (private workspace) and returns the one-time URL to open. */
export const openLocalAi = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ url: string }> => {
    const cfg = localAiConfig(process.env);
    if (!cfg) throw new Error("Local AI is not set up yet.");
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    if (await shopHoldsControlled(aiShopQuery(shopId, context.userId), shopId)) {
      throw new Error("AnythingLLM is off for this shop because it holds controlled documents.");
    }
    const rows = await sql.query<{ name: string | null; email: string | null }>(
      `select name, email from "user" where id = $1 limit 1`,
      [context.userId],
    );
    try {
      const url = await openLocalAiSession(
        cfg,
        { id: context.userId, email: rows[0]?.email ?? null, name: rows[0]?.name ?? null },
        (input, init) => fetch(input, init),
        () => randomBytes(24).toString("base64url"),
      );
      return { url };
    } catch (err) {
      if (err instanceof LocalAiError) throw new Error(err.message);
      throw err;
    }
  });
