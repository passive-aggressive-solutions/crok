import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";
import { isDeveloperEmail, isOwnerEmail } from "@/lib/shop";
import { refreshOwners } from "@/lib/owner-store";
import {
  deviceTarget,
  endAllSessions,
  listDevicePasses,
  revokeDevice,
  type DevicePass,
  type Q,
} from "@/lib/auth/mfa-pass-core";

function asQ(sql: Awaited<ReturnType<typeof getSql>>): Q {
  return (text, params) => sql.query(text, params ?? []);
}

async function ownerOf(sql: Awaited<ReturnType<typeof getSql>>, userId: string): Promise<boolean> {
  await refreshOwners();
  const rows = await sql.query<{ email: string }>(`select email from "user" where id = $1`, [userId]);
  const email = String(rows[0]?.email || "");
  return isOwnerEmail(email) || isDeveloperEmail(email);
}

const who = z.object({ userId: z.string().optional() }).optional();

/** This person's authenticator passes. An owner may pass another user's id. */
export const listSignedInDevices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .inputValidator(who)
  .handler(async ({ context, data }): Promise<{ devices: DevicePass[]; self: boolean }> => {
    const sql = await getSql();
    const target = deviceTarget(context.userId, data?.userId, await ownerOf(sql, context.userId));
    const devices = await listDevicePasses(asQ(sql), target, context.sessionId);
    return { devices, self: target === context.userId };
  });

/** End one device's pass and sign-in. */
export const revokeSignedInDevice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ sessionId: z.string().min(1), userId: z.string().optional() }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const target = deviceTarget(context.userId, data.userId, await ownerOf(sql, context.userId));
    const gone = await revokeDevice(asQ(sql), target, data.sessionId);
    if (!gone) throw new Error("That device is already signed out.");
    await noteChange(
      context.userId,
      "security",
      target === context.userId ? "{who} signed out one device." : "{who} signed out one of another person's devices.",
    );
    return { ok: true as const, self: target === context.userId, current: data.sessionId === context.sessionId };
  });

/** Clear every pass and every sign-in for this person. */
export const signOutEverywhere = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(who)
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const target = deviceTarget(context.userId, data?.userId, await ownerOf(sql, context.userId));
    await endAllSessions(asQ(sql), target);
    await noteChange(
      context.userId,
      "security",
      target === context.userId ? "{who} signed out every device." : "{who} signed out every device for another person.",
    );
    return { ok: true as const, self: target === context.userId };
  });
