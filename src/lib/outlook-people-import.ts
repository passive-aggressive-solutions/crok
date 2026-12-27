/**
 * Owner or admin imports Outlook contacts into the People roster.
 * The file is scanned, then read. Only the work contact is staged.
 * Home and other addresses are dropped in the parser before that write.
 * Commit and undo spend the same step-up grant as the other major imports.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { requireCleanUpload } from "@/lib/file-scan";
import { cachedColumnExists } from "@/lib/schema-probe";
import { requireTables } from "@/lib/schema-ready";
import { inShopTransaction } from "@/lib/shop-tx";
import {
  canImportOutlookPeople,
  commitOutlookBatch,
  latestOutlookBatch,
  stageOutlookBatch,
  undoOutlookBatch,
} from "@/lib/outlook-people-import-core";

const TABLES = ["employees", "employee_records", "people_import_batches", "people_import_rows", "people_import_log"];

const choice = z.object({
  rowNo: z.number().int().positive(),
  action: z.enum(["add", "update", "skip"]),
});

async function gate(userId: string) {
  const me = await shopAccessFor(userId);
  if (!canImportOutlookPeople(me)) throw new Error("Only an owner or admin can import people.");
  const shopId = await shopIdFor(userId);
  const sql = await getSql();
  const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []);
  await requireTables(q, TABLES, "People import");
  if (!(await cachedColumnExists(q, "employee_records", "country"))) throw new Error("People import is not set up.");
  return { shopId, userId };
}

function fileBytes(base64: string): Uint8Array {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 1 || bytes.length > 1_000_000) throw new Error("That file is empty or too large.");
  return new Uint8Array(bytes);
}

export const listOutlookImports = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { shopId, userId } = await gate(context.userId);
    return inShopTransaction((q) => latestOutlookBatch(q, shopId), { shopId, userId });
  });

export const stageOutlookPeople = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        filename: z.string().min(1).max(200),
        base64: z.string().min(1).max(2_000_000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { shopId, userId } = await gate(context.userId);
    const name = data.filename.trim().toLowerCase();
    if (!name.endsWith(".csv") && !name.endsWith(".vcf") && !name.endsWith(".vcard") && !name.endsWith(".txt")) {
      throw new Error("Upload a CSV or vCard, or paste a list.");
    }
    const bytes = fileBytes(data.base64);
    await requireCleanUpload(bytes, "contacts.csv");
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return inShopTransaction((q) => stageOutlookBatch(q, shopId, userId, text), { shopId, userId });
  });

export const commitOutlookImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        batchId: z.number().int().positive(),
        grantId: z.string().max(80).optional(),
        overwrite: z.boolean().optional(),
        rows: z.array(choice).max(5000),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { shopId, userId } = await gate(context.userId);
    const { value, proof } = await inShopTransaction(
      (q) =>
        commitMajorStep(q, userId, "people.outlook", data.grantId ?? "", process.env, String(data.batchId), () =>
          commitOutlookBatch(q, shopId, userId, data.batchId, data.overwrite === true, data.rows),
        ),
      { shopId, userId },
    );
    await noteChange(
      userId,
      "people",
      `{who} imported ${value.added + value.updated} people from Outlook contacts (${value.added} new, ${value.updated} updated, ${value.skipped} skipped).`,
    );
    return { added: value.added, updated: value.updated, skipped: value.skipped, proof };
  });

export const undoOutlookImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        batchId: z.number().int().positive(),
        grantId: z.string().max(80).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { shopId, userId } = await gate(context.userId);
    const { value, proof } = await inShopTransaction(
      (q) =>
        commitMajorStep(q, userId, "people.outlook-undo", data.grantId ?? "", process.env, String(data.batchId), () =>
          undoOutlookBatch(q, shopId, userId, data.batchId),
        ),
      { shopId, userId },
    );
    await noteChange(
      userId,
      "people",
      `{who} undid an Outlook people import (${value.removed} removed, ${value.restored} restored).`,
    );
    return { removed: value.removed, restored: value.restored, kept: value.kept, proof };
  });
