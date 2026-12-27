/** Server functions for invite-only set-password links (security audit C1). */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { crokpitMiddleware } from "@/lib/crokpit";

async function req(): Promise<Request | null> {
  const { getRequest } = await import("@tanstack/react-start/server");
  try {
    return getRequest();
  } catch {
    return null;
  }
}

/** Owner/Admin (CROKPIT): make a new invite link for one employee. Revokes any earlier link. */
export const issueEmployeeInvite = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator((i: unknown) => z.object({ employeeId: z.number().int().positive() }).parse(i))
  .handler(async ({ context, data }) => {
    const { createEmployeeInvite } = await import("@/lib/auth/invite.server");
    const { noteChange } = await import("@/lib/changelog");
    const { shopIdFor } = await import("@/lib/access");
    // The roster stores the person on the current shop (shopIdFor), which is
    // not the signed-in user id once the shop has its own id. The invite still
    // requires that employees row (id + shop_id). It does not look in other shops.
    const shopId = await shopIdFor(context.userId);
    const r = await createEmployeeInvite(shopId, context.userId, data.employeeId, await req());
    await noteChange(context.userId, "security", `{who} sent a set-password invite to ${r.email}${r.emailed ? " by email" : ""}.`);
    return r;
  });

/** Public: is this invite link live? Answers only with the email it was sent to. */
export const checkInviteLink = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => z.object({ token: z.string().max(128) }).parse(i))
  .handler(async ({ data }) => {
    const { checkInvite } = await import("@/lib/auth/invite.server");
    return checkInvite(data.token, await req());
  });

/** Public: set the first password with an invite link. Uses the link up. */
export const acceptInviteLink = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) =>
    z.object({
      token: z.string().max(128),
      email: z.string().max(320),
      password: z.string().max(256),
      confirmPassword: z.string().max(256),
    }).parse(i),
  )
  .handler(async ({ data }) => {
    const { acceptInvite } = await import("@/lib/auth/invite.server");
    return acceptInvite(data.token, data.email, data.password, data.confirmPassword, await req());
  });
