import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { env } from "@/lib/env.server";
import { officeAutosaveConfigured, mintOfficeTicket } from "@/lib/office-ticket.server";
import { inShopTransaction } from "@/lib/shop-tx";

const SIGNER = "https://office.crok.us.com";

type PermitMint = (secret: string, uid: string, id: string, now?: number) => string;

/** Permanently delete one My Files trash item. The office host still checks the permit. */
export const purgeMyFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.string().regex(/^[a-f0-9]{16}$/), grantId: z.string().max(80).optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!officeAutosaveConfigured()) throw new Error("My Files is not configured.");
    const { createRequire } = await import("node:module");
    const { mintCubbyPurgePermit } = createRequire(import.meta.url)("../../scripts/cubby-purge-permit.cjs") as {
      mintCubbyPurgePermit: PermitMint;
    };
    const { proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "myfiles.purge", data.grantId ?? "", process.env, data.id, async () => {
        const secret = env("OFFICE_TICKET_SECRET") ?? "";
        const permit = mintCubbyPurgePermit(secret, context.userId, data.id);
        const { ticket } = mintOfficeTicket(context.userId);
        const res = await fetch(`${SIGNER}/crok/cubby/trash/${data.id}/purge`, {
          method: "POST",
          headers: { authorization: `Bearer ${ticket}`, "content-type": "application/json" },
          body: JSON.stringify({ permit }),
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(typeof body.error === "string" ? body.error : "That file was not deleted. Nothing was changed.");
        }
        return { ok: true as const };
      }),
    );
    return { ok: true as const, proof };
  });
