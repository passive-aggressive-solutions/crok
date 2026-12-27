import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { ctx, type Ctx } from "@/lib/recruit";
import { redactPii } from "@/lib/seeker/profile-core";
import {
  canTalentSearch,
  cleanQuery,
  limitReason,
  toCard,
  watermarkText,
  type CardRow,
  type LimitCounts,
  type TalentCard,
} from "@/lib/talent-core";

/**
 * Careers resume bank, step 3: employer talent search inside /recruit (permission recruit.talent_search).
 * Only seekers with a verified email, MFA on, visibility not hidden and an unexpired profile are found.
 * Every search and profile view is written to talent_audit; views are rate limited and watermarked.
 * Until migration 0074 (and 0072/0073) exist this answers "not ready".
 */

const PAGE = 20;
const NOT_READY = "Talent search turns on when this change reaches production.";

async function ready(c: Ctx): Promise<boolean> {
  const r = await c.sql.query<{ a: string | null; b: string | null; d: string | null }>(
    `select to_regclass('talent_audit')::text as a, to_regclass('seeker_profile')::text as b, to_regclass('talent_search_grant')::text as d`,
  );
  return Boolean(r[0]?.a && r[0]?.b && r[0]?.d);
}

async function granted(c: Ctx): Promise<boolean> {
  const r = await c.sql.query<{ n: number }>(
    `select count(*)::int as n from talent_search_grant where shop_id = $1 and employee_id = $2`,
    [c.shopId, c.employeeId],
  );
  return (r[0]?.n ?? 0) > 0;
}

async function talentCtx(userId: string) {
  const c = await ctx(userId);
  if (!(await ready(c))) return { c, ready: false as const, allowed: false };
  return { c, ready: true as const, allowed: canTalentSearch(c.role, await granted(c)) };
}

async function mustSearch(userId: string): Promise<Ctx> {
  const t = await talentCtx(userId);
  if (!t.ready) throw new Error(NOT_READY);
  if (!t.allowed) throw new Error("You don't have talent search. A Recruit Admin can turn it on for you.");
  return t.c;
}

async function counts(c: Ctx): Promise<LimitCounts> {
  const r = await c.sql.query<{ vh: number; vd: number; sd: number; sh: number }>(
    `select
       count(*) filter (where employee_id = $2 and action = 'view' and created_at > now() - interval '1 hour')::int as vh,
       count(*) filter (where employee_id = $2 and action = 'view' and created_at > now() - interval '1 day')::int as vd,
       count(*) filter (where action = 'view' and created_at > now() - interval '1 day')::int as sd,
       count(*) filter (where employee_id = $2 and action = 'search' and created_at > now() - interval '1 hour')::int as sh
     from talent_audit where shop_id = $1 and created_at > now() - interval '1 day'`,
    [c.shopId, c.employeeId],
  );
  const x = r[0];
  return { viewsHour: x?.vh ?? 0, viewsDay: x?.vd ?? 0, shopViewsDay: x?.sd ?? 0, searchesHour: x?.sh ?? 0 };
}

async function audit(c: Ctx, action: "search" | "view" | "denied", seekerId: string | null, query: unknown): Promise<number> {
  const r = await c.sql.query<{ id: number }>(
    `insert into talent_audit (shop_id, employee_id, action, seeker_id, query) values ($1, $2, $3, $4, $5::jsonb) returning id`,
    [c.shopId, c.employeeId, action, seekerId, JSON.stringify(query ?? {})],
  );
  return Number(r[0]?.id ?? 0);
}

/** Per-company opaque ref: the same seeker has a different ref in every company. */
const REF_SQL = `upper(left(md5($1::text || ':' || p.seeker_id), 8))`;
const FINDABLE = `p.visibility <> 'hidden' and coalesce(u."twoFactorEnabled", false) and u."emailVerified" and p.expires_at > now()`;
const CARD_COLS = `${REF_SQL} as ref, p.seeker_id, p.visibility, u.name, p.headline, p.city, p.state, p.remote, p.years_experience,
  p.availability, p.willing_to_relocate, p.last_active_at,
  coalesce((select array_agg(s.name order by s.years desc nulls last, s.name) from seeker_skill s where s.seeker_id = p.seeker_id), '{}') as skills,
  coalesce((select array_agg(ct.name order by ct.name) from seeker_cert ct where ct.seeker_id = p.seeker_id), '{}') as certs`;

export type TalentAccess = { ready: boolean; allowed: boolean; admin: boolean; managers: { id: number; name: string; granted: boolean }[] };

export const getTalentAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<TalentAccess> => {
    const t = await talentCtx(context.userId);
    const admin = t.c.role === "admin";
    if (!t.ready) return { ready: false, allowed: false, admin, managers: [] };
    let managers: TalentAccess["managers"] = [];
    if (admin) {
      managers = await t.c.sql.query<{ id: number; name: string; granted: boolean }>(
        `select e.id, e.name, exists (select 1 from talent_search_grant g where g.shop_id = e.shop_id and g.employee_id = e.id) as granted
           from employees e where e.shop_id = $1 and e.active = true order by e.name`,
        [t.c.shopId],
      );
    }
    return { ready: true, allowed: t.allowed, admin, managers };
  });

export const setTalentGrant = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ employeeId: z.number().int().positive(), on: z.boolean() }))
  .handler(async ({ context, data }) => {
    const t = await talentCtx(context.userId);
    if (!t.ready) throw new Error(NOT_READY);
    if (t.c.role !== "admin") throw new Error("Only a Recruit Admin can change who has talent search.");
    const e = await t.c.sql.query<{ name: string }>(`select name from employees where shop_id = $1 and id = $2`, [t.c.shopId, data.employeeId]);
    if (!e[0]) throw new Error("That person isn't in your company.");
    if (data.on) {
      await t.c.sql.query(
        `insert into talent_search_grant (shop_id, employee_id, granted_by) values ($1, $2, $3) on conflict do nothing`,
        [t.c.shopId, data.employeeId, t.c.employeeId],
      );
    } else {
      await t.c.sql.query(`delete from talent_search_grant where shop_id = $1 and employee_id = $2`, [t.c.shopId, data.employeeId]);
    }
    await noteChange(context.userId, "recruit", `{who} ${data.on ? "gave" : "removed"} talent search ${data.on ? "to" : "from"} ${e[0].name}.`);
    return { ok: true };
  });

const QueryIn = z.object({
  q: z.string().max(200).default(""),
  state: z.string().max(2).default(""),
  remote: z.string().max(10).default(""),
  minYears: z.number().default(0),
  availability: z.string().max(12).default(""),
  page: z.number().default(0),
});

export type TalentResults = { cards: TalentCard[]; more: boolean; page: number };

export const searchTalent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(QueryIn)
  .handler(async ({ context, data }): Promise<TalentResults> => {
    const c = await mustSearch(context.userId);
    const q = cleanQuery(data);
    const why = limitReason("search", await counts(c));
    if (why) {
      await audit(c, "denied", null, { ...q, kind: "search" });
      throw new Error(why);
    }
    await audit(c, "search", null, q);
    const rows = await c.sql.query<CardRow & { seeker_id: string }>(
      `select ${CARD_COLS}
         from seeker_profile p join seeker_user u on u.id = p.seeker_id
        where ${FINDABLE}
          and ($2::text = '' or p.search_tsv @@ websearch_to_tsquery('english', $2))
          and ($3::text = '' or p.state = $3 or p.willing_to_relocate)
          and ($4::text = '' or p.remote = $4 or p.remote = 'any')
          and p.years_experience >= $5::int
          and ($6::text = '' or p.availability = $6) and p.availability <> 'not_looking'
        order by case when $2::text = '' then 0 else ts_rank(p.search_tsv, websearch_to_tsquery('english', $2)) end desc,
                 p.last_active_at desc
        limit ${PAGE + 1} offset $7::int`,
      [c.shopId, q.q, q.state, q.remote, q.minYears, q.availability, q.page * PAGE],
    );
    return { cards: rows.slice(0, PAGE).map((r) => toCard(r, redactPii)), more: rows.length > PAGE, page: q.page };
  });

export type TalentProfile = { card: TalentCard; summary: string; resume: string; watermark: string };

export const viewTalent = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ ref: z.string().regex(/^[0-9A-F]{8}$/) }))
  .handler(async ({ context, data }): Promise<TalentProfile> => {
    const c = await mustSearch(context.userId);
    const rows = await c.sql.query<CardRow & { seeker_id: string; summary: string }>(
      `select ${CARD_COLS}, p.summary from seeker_profile p join seeker_user u on u.id = p.seeker_id
        where ${FINDABLE} and ${REF_SQL} = $2 limit 1`,
      [c.shopId, data.ref],
    );
    const r = rows[0];
    if (!r) throw new Error("That profile isn't available any more.");
    const rep = await c.sql.query<{ n: number }>(
      `select count(*)::int as n from talent_audit where shop_id = $1 and employee_id = $2 and seeker_id = $3 and action = 'view' and created_at > now() - interval '1 day'`,
      [c.shopId, c.employeeId, r.seeker_id],
    );
    const why = limitReason("view", await counts(c), (rep[0]?.n ?? 0) > 0);
    if (why) {
      await audit(c, "denied", r.seeker_id, { ref: data.ref, kind: "view" });
      throw new Error(why);
    }
    const auditId = await audit(c, "view", r.seeker_id, { ref: data.ref });
    const [who, co, file] = await Promise.all([
      c.sql.query<{ name: string }>(`select name from employees where shop_id = $1 and id = $2`, [c.shopId, c.employeeId]),
      c.sql.query<{ company_name: string }>(`select company_name from recruit_careers_site where shop_id = $1`, [c.shopId]).catch(() => []),
      c.sql.query<{ text_redacted: string }>(
        `select text_redacted from seeker_file where seeker_id = $1 and scan_status = 'clean' order by created_at desc limit 1`,
        [r.seeker_id],
      ),
    ]);
    const watermark = watermarkText({ viewer: who[0]?.name ?? "", company: co[0]?.company_name || c.shopId, auditId, at: new Date() });
    await c.sql.query(`update talent_audit set watermark = $2 where id = $1`, [auditId, watermark]);
    return {
      card: toCard(r, redactPii),
      summary: redactPii(r.summary, r.name).slice(0, 4000),
      resume: redactPii(file[0]?.text_redacted ?? "", r.name),
      watermark,
    };
  });
