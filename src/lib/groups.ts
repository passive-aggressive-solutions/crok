import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { shopIdFor } from "@/lib/access";
import { isDeveloperEmail, isOwnerEmail } from "@/lib/shop";
import { refreshOwners } from "@/lib/owner-store";

export const UPLOADERS = "uploaders";

let ready = false;

async function ensureGroups() {
  if (ready) return;
  const sql = await getSql();
  await sql.query(
    `insert into shop_groups (slug, label) values ($1, $2) on conflict (slug) do nothing`,
    [UPLOADERS, "Uploaders"],
  );
  ready = true;
}

async function callerEmail(userId: string) {
  await refreshOwners();
  const sql = await getSql();
  const who = await sql.query<{ email: string }>(
    `select coalesce("email",'') as email from "user" where id = $1`,
    [userId],
  );
  return who[0]?.email ?? "";
}

export async function isUploader(userId: string): Promise<boolean> {
  await ensureGroups();
  const email = await callerEmail(userId);
  if (isOwnerEmail(email) || isDeveloperEmail(email)) return true;
  const sql = await getSql();
  const rows = await sql.query<{ n: number }>(
    `select count(*)::int as n
     from employee_groups g
     join employees e on e.id = g.employee_id
     where g.group_slug = $1
       and e.active = true
       and (e.user_id = $2 or lower(e.email) = $3)`,
    [UPLOADERS, userId, email.trim().toLowerCase()],
  );
  return Number(rows[0]?.n || 0) > 0;
}

export const listUploaders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await ensureGroups();
    const shop = await shopIdFor(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ id: number; name: string; email: string; on: boolean }>(
      `select e.id, e.name, e.email, (g.employee_id is not null) as on
       from employees e
       left join employee_groups g on g.employee_id = e.id and g.group_slug = $2
       where e.shop_id = $1 and e.active = true
       order by e.name`,
      [shop, UPLOADERS],
    );
    return { people: rows.map((r) => ({ employeeId: Number(r.id), name: r.name, email: r.email, on: Boolean(r.on) })) };
  });

export const setUploader = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ employeeId: z.number().int(), on: z.boolean() }).parse(input))
  .handler(async ({ context, data }) => {
    const email = await callerEmail(context.userId);
    if (!isOwnerEmail(email) && !isDeveloperEmail(email)) {
      throw new Error("Only an owner can change Uploaders.");
    }
    await ensureGroups();
    const sql = await getSql();
    if (data.on) {
      await sql.query(
        `insert into employee_groups (employee_id, group_slug) values ($1, $2) on conflict do nothing`,
        [data.employeeId, UPLOADERS],
      );
    } else {
      await sql.query(`delete from employee_groups where employee_id = $1 and group_slug = $2`, [
        data.employeeId,
        UPLOADERS,
      ]);
    }
    return { ok: true as const, on: data.on };
  });
