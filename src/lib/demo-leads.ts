/**
 * Software-owner setting for demo signup leads: which shop's CRM receives them
 * and which address is emailed. Everyone else gets an empty, read-only answer.
 * The signed-in user's email is read from the user table; nothing the browser
 * sends decides who the owner is.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { withInstallScope } from "@/lib/shop-scope";
import { refreshOwners } from "@/lib/owner-store";
import { isOwnerEmail, ownerEmails } from "@/lib/shop";
import type { Q } from "@/lib/industry-demo/core.ts";
import { DEMO_LEAD_NOT_OWNER, readLeadSettingsView, saveLeadSettings } from "@/lib/industry-demo/leads.ts";

async function ownerContext(userId: string) {
  await refreshOwners();
  const sql = await getSql();
  const rows = await sql.query<{ email: string }>(`select coalesce("email", '') as email from "user" where id = $1`, [userId]);
  const q: Q = (text, params) => sql.query(text, params ?? []);
  return { q, canManage: isOwnerEmail(rows[0]?.email ?? "") };
}

/** The lead tables are forced row security; these settings are install-wide, so read and write them in the install scope. */
function inInstall<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  return withInstallScope((tx) => fn((text, params) => tx.query(text, params ?? [])));
}

export const getDemoLeadSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { q, canManage } = await ownerContext(context.userId);
    if (!canManage) return readLeadSettingsView(q, ownerEmails(), false);
    try {
      return await inInstall((iq) => readLeadSettingsView(iq, ownerEmails(), true));
    } catch {
      // Migration not applied yet: show nothing rather than an error on the CRM.
      return readLeadSettingsView(q, ownerEmails(), false);
    }
  });

export const saveDemoLeadSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z.object({ shopId: z.string().max(80), alertEmail: z.string().max(320) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { canManage } = await ownerContext(context.userId);
    if (!canManage) throw new Error(DEMO_LEAD_NOT_OWNER);
    return inInstall(async (iq) => {
      await saveLeadSettings(iq, { shopId: data.shopId, alertEmail: data.alertEmail, by: context.userId, canManage: true });
      return readLeadSettingsView(iq, ownerEmails(), true);
    });
  });
