import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { APP_MODULES } from "@/lib/modules";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { noteChange } from "@/lib/changelog";
import { requireCleanUpload } from "@/lib/file-scan";
import { withShopScope } from "@/lib/shop-scope";
import { inShopTransaction } from "@/lib/shop-tx";
import { canImportDirectory } from "@/lib/windows-core";
import {
  directoryProtectedRefusal,
  applyDirectoryPlan,
  parseDirectoryFile,
  planDirectoryImport,
} from "@/lib/directory-import-core";
import { directoryImportScope } from "@/lib/directory-import-scope";
import { refreshOwners } from "@/lib/owner-store";
import { protectedShopEmails } from "@/lib/shop";

const ALLOWED_ROLES = ["admin", "it_admin", "it", "chief_estimator", "estimator", "viewer"] as const;

/**
 * Owner or Admin loads a CSV or LDIF of people into this shop.
 * The file is scanned, then read. It is not stored. Password columns are ignored.
 * The install-owner address and developer addresses are refused.
 */
export const importDirectory = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        filename: z.string().min(1).max(200),
        base64: z.string().min(1).max(2_000_000),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canImportDirectory(me)) throw new Error("Only an owner or admin can import people.");
    const filename = data.filename.trim();
    if (!/\.(csv|ldif|ldi)$/i.test(filename)) throw new Error("Upload a CSV or LDIF file.");
    const bytes = Buffer.from(data.base64, "base64");
    if (bytes.length < 1 || bytes.length > 1_000_000) throw new Error("That file is empty or too large.");
    await requireCleanUpload(bytes, filename);
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const parsed = parseDirectoryFile(filename, text, ALLOWED_ROLES);
    await refreshOwners();
    const protectedEmails = protectedShopEmails();
    const refusal = directoryProtectedRefusal(parsed, protectedEmails);
    if (refusal) throw new Error(refusal);
    const shopId = await shopIdFor(context.userId);
    const existing = await withShopScope(shopId, context.userId, (tx) =>
      tx.query<{ email: string }>(`select email from employees where shop_id = $1`, [shopId]),
    );
    const plan = planDirectoryImport(
      existing.map((row) => row.email),
      parsed,
      ALLOWED_ROLES,
      protectedEmails,
    );
    if (!plan.add.length && !plan.update.length) throw new Error("No people in that file.");
    const scope = await directoryImportScope(new Uint8Array(bytes));
    const { value, proof } = await inShopTransaction(async (q) => {
      await q(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', $2, true)`, [shopId, context.userId]);
      return commitMajorStep(q, context.userId, "directory.import", data.grantId ?? "", process.env, scope, () =>
        applyDirectoryPlan(q, shopId, plan, APP_MODULES, protectedEmails),
      );
    });
    const kind = /\.csv$/i.test(filename) ? "CSV" : "LDIF";
    await noteChange(
      context.userId,
      "people",
      `{who} imported ${value.added + value.updated} people from a ${kind} file (${value.added} new, ${plan.skipped} skipped).`,
    );
    return { added: value.added, updated: value.updated, skipped: plan.skipped, proof };
  });
