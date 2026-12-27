import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import type { Query } from "@/lib/approvals-settings";
import {
  DEVELOPER_TEST_FORBIDDEN,
  developerTestShortcutEmail,
  canEditDeveloperTest,
  developerTestSentences,
  dougOffer,
  masterEnabled,
  type DeveloperTester,
  type ShopPersonOption,
} from "@/lib/developer-test-core";

export type DeveloperTestDesk = {
  canEdit: boolean;
  enabled: boolean;
  testers: DeveloperTester[];
  people: ShopPersonOption[];
  doug: ShopPersonOption | null;
  dougEmail: string;
};

async function gate(userId: string) {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const q: Query = (text, params) => sql.query(text, params);
  return { me, shopId, q, canEdit: canEditDeveloperTest(me) };
}

async function people(q: Query, shopId: string): Promise<ShopPersonOption[]> {
  const rows = await q<{ user_id: string; name: string; email: string }>(
    `select e.user_id, e.name, coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email
       from employees e
       left join "user" u on u.id = e.user_id
      where e.shop_id = $1 and e.active and coalesce(btrim(e.user_id), '') <> ''
      order by e.name`,
    [shopId],
  ).catch(() => [] as { user_id: string; name: string; email: string }[]);
  return rows.map((row) => ({ userId: row.user_id, name: row.name, email: row.email }));
}

export const getDeveloperTestDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<DeveloperTestDesk> => {
    const { shopId, q, canEdit } = await gate(context.userId);
    const blank: DeveloperTestDesk = { canEdit: false, enabled: true, testers: [], people: [], doug: null, dougEmail: developerTestShortcutEmail() };
    if (!canEdit) return blank;
    const mode = await q<{ enabled: boolean }>(`select enabled from developer_test_mode where shop_id = $1`, [shopId]).catch(() => [] as { enabled: boolean }[]);
    const testers = await q<{ user_id: string; testing: boolean; name: string; email: string }>(
      `select t.user_id, t.testing, coalesce(e.name, u.name, t.user_id) as name,
              coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email
         from developer_testers t
         left join employees e on e.shop_id = t.shop_id and e.user_id = t.user_id
         left join "user" u on u.id = t.user_id
        where t.shop_id = $1
        order by name`,
      [shopId],
    ).catch(() => [] as { user_id: string; testing: boolean; name: string; email: string }[]);
    const roster = await people(q, shopId);
    const listed: DeveloperTester[] = testers.map((row) => ({
      userId: row.user_id,
      name: row.name,
      email: row.email,
      testing: Boolean(row.testing),
    }));
    return {
      canEdit: true,
      enabled: masterEnabled(mode[0]?.enabled),
      testers: listed,
      people: roster,
      doug: dougOffer(roster, listed),
      dougEmail: developerTestShortcutEmail(),
    };
  });

const Id = z.string().min(1).max(200);

async function personOnShop(q: Query, shopId: string, userId: string): Promise<ShopPersonOption> {
  const rows = await q<{ user_id: string; name: string; email: string }>(
    `select e.user_id, e.name, coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email
       from employees e
       left join "user" u on u.id = e.user_id
      where e.shop_id = $1 and e.user_id = $2
      limit 1`,
    [shopId, userId],
  );
  const row = rows[0];
  if (!row) throw new Error("That person is not on this shop.");
  return { userId: row.user_id, name: row.name, email: row.email };
}

export const setDeveloperTestMaster = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { shopId, q, canEdit } = await gate(context.userId);
    if (!canEdit) throw new Error(DEVELOPER_TEST_FORBIDDEN);
    await q(
      `insert into developer_test_mode (shop_id, enabled, updated_by, updated_at)
       values ($1, $2, $3, now())
       on conflict (shop_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`,
      [shopId, data.enabled, context.userId],
    );
    await noteChange(context.userId, "settings", developerTestSentences("master", "", data.enabled));
    return { enabled: data.enabled };
  });

export const addDeveloperTester = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ userId: Id, testing: z.boolean().optional() }))
  .handler(async ({ context, data }) => {
    const { shopId, q, canEdit } = await gate(context.userId);
    if (!canEdit) throw new Error(DEVELOPER_TEST_FORBIDDEN);
    const person = await personOnShop(q, shopId, data.userId);
    const testing = data.testing === true;
    await q(
      `insert into developer_testers (shop_id, user_id, testing, created_by, updated_by)
       values ($1, $2, $3, $4, $4)
       on conflict (shop_id, user_id) do nothing`,
      [shopId, person.userId, testing, context.userId],
    );
    await noteChange(context.userId, "settings", developerTestSentences("add", person.name, testing));
    return { ok: true as const };
  });

export const removeDeveloperTester = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ userId: Id }))
  .handler(async ({ context, data }) => {
    const { shopId, q, canEdit } = await gate(context.userId);
    if (!canEdit) throw new Error(DEVELOPER_TEST_FORBIDDEN);
    const person = await personOnShop(q, shopId, data.userId).catch(() => ({ userId: data.userId, name: data.userId, email: "" }));
    const gone = await q<{ user_id: string }>(
      `delete from developer_testers where shop_id = $1 and user_id = $2 returning user_id`,
      [shopId, data.userId],
    );
    if (!gone[0]) throw new Error("That developer is not on this shop.");
    await noteChange(context.userId, "settings", developerTestSentences("remove", person.name, false));
    return { ok: true as const };
  });

export const setDeveloperTesting = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ userId: Id, testing: z.boolean() }))
  .handler(async ({ context, data }) => {
    const { shopId, q, canEdit } = await gate(context.userId);
    if (!canEdit) throw new Error(DEVELOPER_TEST_FORBIDDEN);
    const person = await personOnShop(q, shopId, data.userId);
    const updated = await q<{ user_id: string }>(
      `update developer_testers set testing = $3, updated_by = $4, updated_at = now()
        where shop_id = $1 and user_id = $2 returning user_id`,
      [shopId, person.userId, data.testing, context.userId],
    );
    if (!updated[0]) throw new Error("That developer is not on this shop.");
    await noteChange(context.userId, "settings", developerTestSentences("testing", person.name, data.testing));
    return { testing: data.testing };
  });
