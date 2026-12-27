/**
 * Which office belongs to an estimate job.
 *
 * A job number is unique inside one shop, not across shops. Match field_jobs
 * on shop_id first. When several rows in that shop still match, the estimate
 * id (source_project_id) wins over a shared number or source_ref.
 * Missing tables or columns leave the office blank.
 */

export type JobOffice = { name: string; timeZone: string };

export const EMPTY_JOB_OFFICE: JobOffice = { name: "", timeZone: "" };

/** Shop of the estimate's user. $1 is the report scope (user ids, which include the shop id). */
export const PROJECT_SHOP_SQL = `coalesce(
  (
    select e.shop_id from employees e
     where e.user_id = p.user_id and coalesce(btrim(e.shop_id), '') <> ''
     order by (e.shop_id = any($1::text[])) desc, e.id
     limit 1
  ),
  p.user_id
)`;

function fieldJobMatchSql(projectId: string, numberExpr: string, shopExpr: string): string {
  return `nullif(to_jsonb(f) ->> 'shop_id', '') = ${shopExpr}
     and (
       f.source_project_id = ${projectId}
       or (coalesce(f.source_ref, '') <> '' and f.source_ref = ${numberExpr})
       or f.number = ${numberExpr}
     )
   order by (f.source_project_id = ${projectId}) desc nulls last, f.id desc
   limit 1`;
}

/** Job page: $1 project id, $2 number, $3 shop id. */
export const JOB_OFFICE_LOOKUP_SQL = `
  select ol.name, coalesce(to_jsonb(ol) ->> 'time_zone', '') as time_zone
    from field_jobs f
    join office_locations ol
      on ol.id = nullif(to_jsonb(f) ->> 'office_id', '')::int
     and nullif(to_jsonb(ol) ->> 'shop_id', '') = nullif(to_jsonb(f) ->> 'shop_id', '')
   where ${fieldJobMatchSql("$1", "$2", "$3")}`;

/** Schedule report: project alias p, scope $1. Office must be that shop's office. */
export const SCHEDULE_JOB_OFFICE_JOIN = `
            left join lateral (
              select nullif(to_jsonb(f) ->> 'office_id', '')::int as office_id,
                     nullif(to_jsonb(f) ->> 'shop_id', '') as shop_id
                from field_jobs f
               where ${fieldJobMatchSql("p.id", "p.number", PROJECT_SHOP_SQL)}
            ) fj on true
            left join office_locations ol
              on ol.id = fj.office_id
             and nullif(to_jsonb(ol) ->> 'shop_id', '') = fj.shop_id`;

type OfficeRow = { name: string | null; time_zone: string | null };

export async function lookupJobOffice(
  q: (text: string, params?: unknown[]) => Promise<OfficeRow[]>,
  projectId: number,
  number: string,
  shopId: string,
): Promise<JobOffice> {
  const rows = await q(JOB_OFFICE_LOOKUP_SQL, [projectId, number, shopId]);
  const row = rows[0];
  return { name: row?.name ?? "", timeZone: String(row?.time_zone ?? "").trim() };
}

/**
 * Id of the office that owns this estimate, in this shop only.
 * The same match as the job page: shop first, then the estimate id.
 */
export async function lookupProposalOfficeId(
  q: (text: string, params?: unknown[]) => Promise<{ id?: number | string | null }[]>,
  projectId: number,
  number: string,
  shopId: string,
): Promise<number | null> {
  const rows = await q(
    `select ol.id
       from field_jobs f
       join office_locations ol
         on ol.id = nullif(to_jsonb(f) ->> 'office_id', '')::int
        and nullif(to_jsonb(ol) ->> 'shop_id', '') = nullif(to_jsonb(f) ->> 'shop_id', '')
      where ${fieldJobMatchSql("$1", "$2", "$3")}`,
    [projectId, number, shopId],
  );
  const id = Number(rows[0]?.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}
