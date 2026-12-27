import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { getSql } from "@/lib/db";
import { isOwnerEmail } from "@/lib/shop";
import { refreshOwners } from "@/lib/owner-store";
import {
  CLEARED_TABLES,
  EMPLOYEE_LINK_COLUMNS,
  USER_LINK_COLUMNS,
  buildCandidates,
  normalizeDomain,
  pickRemovals,
  removalSentence,
  type EmployeeRow,
  type RemoveCandidate,
  type UserRow,
} from "@/lib/remove-people-core";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { inShopTransaction } from "@/lib/shop-tx";
import { revokeAllMfaPasses } from "@/lib/auth/mfa-pass-core";
import { revokeSignIn } from "@/lib/auth/employment-lock-core";

type Sql = Awaited<ReturnType<typeof getSql>>;

/** Owner only, checked again here on top of crokpitMiddleware (developers can't use this). */
async function assertOwner(sql: Sql, userId: string) {
  await refreshOwners();
  const rows = await sql.query<{ email: string }>(`select coalesce(email, '') as email from "user" where id = $1`, [userId]);
  if (!isOwnerEmail(rows[0]?.email ?? "")) throw new Error("Owner only");
}

const qi = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Read-only dry run: who matches the domain, their MFA state and linked-record counts. */
async function dryRun(sql: Sql, domain: string): Promise<RemoveCandidate[]> {
  const like = `%@${domain}`;
  const users = await sql.query<UserRow>(
    `select u.id, u.email, u.name, m.enabled
       from "user" u left join shop_mfa m on m.user_id = u.id
      where lower(u.email) like $1`,
    [like],
  );
  const employees = await sql.query<EmployeeRow>(
    `select id, user_id, coalesce(email, '') as email, name, role, active from employees
      where lower(email) like $1 or user_id = any($2::text[])`,
    [like, users.map((u) => u.id)],
  );
  const list = buildCandidates(domain, users, employees, isOwnerEmail);
  const userIds = list.flatMap((c) => (c.userId ? [c.userId] : []));
  const empIds = list.flatMap((c) => c.employeeIds);
  const cols = await sql.query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns
      where table_schema = current_schema() and column_name = any($1::text[])
        and not (table_name = any($2::text[]))`,
    [[...USER_LINK_COLUMNS, ...EMPLOYEE_LINK_COLUMNS], [...CLEARED_TABLES]],
  );
  for (const col of cols) {
    const isEmp = (EMPLOYEE_LINK_COLUMNS as readonly string[]).includes(col.column_name);
    const ids = isEmp ? empIds : userIds;
    if (!ids.length) continue;
    const rows = await sql.query<{ id: string; n: number }>(
      `select ${qi(col.column_name)}::text as id, count(*)::int as n from ${qi(col.table_name)}
        where ${qi(col.column_name)}::text = any($1::text[]) group by 1`,
      [ids.map(String)],
    );
    for (const r of rows) {
      const owner = list.find((c) => (isEmp ? c.employeeIds.map(String).includes(r.id) : c.userId === r.id));
      if (owner) owner.links[`${col.table_name}.${col.column_name}`] = (owner.links[`${col.table_name}.${col.column_name}`] ?? 0) + r.n;
    }
  }
  // C1: which half / never-started logins can't finish MFA without an invite.
  const { mayEnrollMfa } = await import("@/lib/auth/invite-core");
  const q = ((text: string, params: unknown[] = []) => sql.query(text, params)) as Parameters<typeof mayEnrollMfa>[0];
  for (const c of list) {
    if (c.userId && c.mfa !== "FULL") c.mayFinishMfa = await mayEnrollMfa(q, c.userId).catch(() => true);
  }
  return list;
}

export const removePeoplePreview = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ domain: z.string().max(200).optional() }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await assertOwner(sql, context.userId);
    const domain = normalizeDomain(data.domain);
    return { domain, people: await dryRun(sql, domain) };
  });

export const removePeopleApply = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({
    domain: z.string().max(200),
    keys: z.array(z.string().max(200)).min(1).max(500),
    confirm: z.literal("REMOVE"),
    grantId: z.string().max(80).optional(),
  }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await assertOwner(sql, context.userId);
    const domain = normalizeDomain(data.domain);
    const picked = pickRemovals(await dryRun(sql, domain), data.keys);
    const { value, proof } = await inShopTransaction(async (q) => {
      const { clearUserMfaMethods } = await import("@/lib/auth/mfa-methods-core");
      return commitMajorStep(q, context.userId, "people.remove", data.grantId ?? "", process.env, domain, async () => {
        const done: string[] = [];
        for (const c of picked) {
          if (c.employeeIds.length) await q(`update employees set active = false where id = any($1::int[])`, [c.employeeIds]);
          if (c.userId) {
            await revokeAllMfaPasses(q, c.userId);
            await q(`delete from shop_mfa where user_id = $1`, [c.userId]);
            await clearUserMfaMethods(q, c.userId);
            await q(`delete from session where "userId" = $1`, [c.userId]);
            await q(`delete from account where "userId" = $1`, [c.userId]);
            // Same revocation as deactivating: reset/verify tokens, invites, Windows seats, keys.
            await revokeSignIn(q, { shopId: "", employeeId: null, userId: c.userId, email: c.email, everywhere: true });
          }
          done.push(c.email);
        }
        return done;
      });
    });
    for (const c of picked) await noteChange(context.userId, "security", removalSentence(c));
    return { removed: value, proof };
  });
