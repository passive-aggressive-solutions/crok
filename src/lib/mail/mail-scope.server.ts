import { dbSource, withTransaction } from "../db.ts";
import { MAIL_SCOPE_SQL, mailScopeParams, type MailScope } from "./mail-scope.ts";
import type { Query } from "./settings-core.ts";

/** A Query whose every statement runs as this person (and company) under mail row security. */
export function mailScopedQuery(scope: MailScope): Query {
  const shop = String(scope.shopId ?? "").trim();
  if (!shop) throw new Error("Mail needs your company. Sign in again.");
  return <T = Record<string, unknown>>(text: string, params: unknown[]) =>
    withTransaction(async (tx) => {
      const local = dbSource === "postgres";
      await tx.query(MAIL_SCOPE_SQL, mailScopeParams(scope, local));
      try {
        return await tx.query<T>(text, params ?? []);
      } finally {
        // The preview database (PGLite) has no per-request transaction here: clear the scope again.
        if (!local) await tx.query(MAIL_SCOPE_SQL, ["", "", "", false]);
      }
    });
}
