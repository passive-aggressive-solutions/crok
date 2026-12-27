/**
 * Owner actions for one company: export, restore, and reset.
 * The handlers stay thin so the client bundle does not open the archive code.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { inShopTransaction } from "@/lib/shop-tx";
import { mfaRequiredForRequests } from "@/lib/auth/auth-mode";
import { authMiddleware } from "@/lib/auth/middleware";
import { passwordMismatch } from "@/lib/auth/password-match";
import type { Q, StepNo } from "@/lib/company-archive-core";

const password = z.string().min(12).max(256);
const confirmPassword = z.string().max(256);

function refuseMismatch(passwordValue: string, confirmValue: string): void {
  const mismatch = passwordMismatch(passwordValue, confirmValue);
  if (mismatch) throw statusError({ ok: false, status: 400, message: mismatch });
}

function statusError(result: StepNo): Error {
  const err = new Error(result.message) as Error & { status?: number };
  if (result.status) err.status = result.status;
  return err;
}

async function sqlFor(): Promise<Q> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  return ((text: string, params?: unknown[]) => sql.query(text, params ?? [])) as Q;
}

export const companyArchiveStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const q = await sqlFor();
    const { listCompanyExports } = await import("@/lib/company-archive-core");
    const result = await listCompanyExports(q, context.userId, process.env);
    if (!result.ok) throw statusError(result);
    return { companyName: result.companyName, exports: result.exports };
  });

const grantId = z.string().max(80);

export const exportCompany = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ password, confirmPassword, grantId }))
  .handler(async ({ context, data }) => {
    refuseMismatch(data.password, data.confirmPassword);
    const { exportCompanyFor } = await import("@/lib/company-archive-core");
    const { value: result, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "company.export", data.grantId, process.env, "", async () => {
        const exported = await exportCompanyFor(q, {
          userId: context.userId,
          password: data.password,
          confirmPassword: data.confirmPassword,
          env: process.env,
        });
        if (!exported.ok) throw statusError(exported);
        return exported;
      }),
    );
    try {
      const { noteChange } = await import("@/lib/changelog");
      await noteChange(context.userId, "company", "{who} exported the company.");
    } catch {
      /* the archive is already written */
    }
    return {
      id: result.id,
      bytes: result.bytes,
      files: result.files,
      tables: result.tables,
      createdAt: result.createdAt,
      proof,
    };
  });

export const restoreCompanyExport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.string().regex(/^[a-f0-9]{32}$/), password, grantId }))
  .handler(async ({ context, data }) => {
    const q = await sqlFor();
    const { ownedExportFile, restoreCompanyFor } = await import("@/lib/company-archive-core");
    const file = await ownedExportFile(q, context.userId, data.id, process.env);
    if (!file.ok) throw statusError(file);
    const { value: result, proof } = await inShopTransaction((tx) =>
      commitMajorStep(tx, context.userId, "company.restore", data.grantId, process.env, data.id, async () => {
        const restored = await restoreCompanyFor(tx, {
          userId: context.userId,
          password: data.password,
          archivePath: file.file,
          env: process.env,
        });
        if (!restored.ok) throw statusError(restored);
        return restored;
      }),
    );
    try {
      const { noteChange } = await import("@/lib/changelog");
      await noteChange(context.userId, "company", "{who} restored the company.");
    } catch {
      /* the restore is already committed */
    }
    return { files: result.files, tables: result.tables, companyName: result.companyName, proof };
  });

export const resetCompany = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({
    password,
    confirmPassword,
    companyName: z.string().max(80),
    code: z.string().max(8).optional(),
    grantId: grantId.optional(),
  }))
  .handler(async ({ context, data }) => {
    refuseMismatch(data.password, data.confirmPassword);
    const stepOn = mfaRequiredForRequests(process.env);
    const { resetCompanyFor } = await import("@/lib/company-archive-core");
    const { value: result, proof } = await inShopTransaction((q) =>
      commitMajorStep(q, context.userId, "company.reset", data.grantId ?? "", process.env, "", async () => {
        const reset = await resetCompanyFor(q, {
          userId: context.userId,
          password: data.password,
          confirmPassword: data.confirmPassword,
          companyName: data.companyName,
          code: data.code ?? "",
          stepUpChecked: stepOn,
          env: process.env,
        });
        if (!reset.ok) throw statusError(reset);
        return reset;
      }),
    );
    try {
      const { noteChange } = await import("@/lib/changelog");
      await noteChange(context.userId, "company", "{who} reset the company.");
    } catch {
      /* the reset is already committed */
    }
    return { id: result.id, createdAt: result.createdAt, companyName: result.companyName, proof };
  });
