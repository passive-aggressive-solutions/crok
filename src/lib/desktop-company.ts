import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import {
  DESKTOP_COMPANY_MODULE_ID,
  DESKTOP_COMPANY_READ_SQL,
  DESKTOP_COMPANY_WRITE_SQL,
  companyDesktopVolume,
  parseCompanyDesktopVolume,
  type DesktopStyle,
} from "@/lib/desktop-style";

export type CompanyDesktopChoice = {
  style: DesktopStyle;
  /** Business owner, or the software owner account. */
  canEdit: boolean;
};

async function readVolume(): Promise<{ style: DesktopStyle; since: string | null }> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ volume: string | null }>(DESKTOP_COMPANY_READ_SQL, [DESKTOP_COMPANY_MODULE_ID]);
    return parseCompanyDesktopVolume(rows[0]?.volume ?? "");
  } catch {
    return { style: "classic", since: null };
  }
}

/** The desktop new people start on. Classic until the business owner changes it. */
export const getCompanyDesktopDefault = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CompanyDesktopChoice> => {
    const me = await shopAccessFor(context.userId);
    if (!me.isOwner) return { style: "classic", canEdit: false };
    const company = await readVolume();
    return { style: company.style, canEdit: true };
  });

/** Business owner and the software owner account. People who already chose keep their style. */
export const setCompanyDesktopDefault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ style: z.enum(["classic", "mint"]) }).parse(input))
  .handler(async ({ context, data }): Promise<CompanyDesktopChoice> => {
    const me = await shopAccessFor(context.userId);
    if (!me.isOwner) throw new Error("Only the business owner can set the desktop for new people.");
    const current = await readVolume();
    if (current.style === data.style && current.since) return { style: current.style, canEdit: true };
    const sql = await getSql();
    await sql.query(DESKTOP_COMPANY_WRITE_SQL, [
      DESKTOP_COMPANY_MODULE_ID,
      companyDesktopVolume(data.style, new Date().toISOString()),
    ]);
    await noteChange(
      context.userId,
      "company",
      `{who} set the desktop for new people to ${data.style === "mint" ? "Mint" : "Classic"}.`,
    );
    return { style: data.style, canEdit: true };
  });
