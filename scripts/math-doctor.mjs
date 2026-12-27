/**
 * Read-only money report for crok doctor.
 * Counts description-only $0 estimate lines, $0 siblings of a priced line,
 * the same source line copied twice onto a job, and $0 job-material lines
 * whose catalog part has a price. Does not update or delete.
 *
 * the deploy operator can run the same counts on prod:
 *
 *   -- $0 lines with an empty part number whose description matches a priced catalog row
 *   select count(distinct li.id) as zero_catalog
 *   from line_items li
 *   join parts p on lower(btrim(p.description)) = lower(btrim(li.description))
 *    and coalesce(p.unit_cost, 0) > 0
 *   where coalesce(li.unit_cost, 0) = 0
 *     and btrim(coalesce(li.part_number, '')) = ''
 *     and btrim(coalesce(li.description, '')) <> '';
 *
 *   -- $0 qty-1 style siblings of a priced line with the same description
 *   select count(distinct z.id) as zero_sibling
 *   from line_items z
 *   join line_items priced
 *     on priced.project_id = z.project_id
 *    and priced.id <> z.id
 *    and lower(btrim(priced.description)) = lower(btrim(z.description))
 *    and coalesce(priced.unit_cost, 0) > 0
 *   where coalesce(z.unit_cost, 0) = 0
 *     and btrim(coalesce(z.part_number, '')) = ''
 *     and btrim(coalesce(z.description, '')) <> '';
 *
 * Detail (still read-only) for one estimate, for example project 48:
 *
 *   select li.id, li.project_id, li.sort_order, li.part_number, li.description,
 *          li.qty, li.unit, li.unit_cost
 *   from line_items li
 *   where li.project_id = 48
 *   order by li.sort_order, li.id;
 */
export const MATH_COUNT_SQL = `
select
  (select count(distinct li.id)::int
     from line_items li
     join parts p
       on lower(btrim(p.description)) = lower(btrim(li.description))
      and coalesce(p.unit_cost, 0) > 0
    where coalesce(li.unit_cost, 0) = 0
      and btrim(coalesce(li.part_number, '')) = ''
      and btrim(coalesce(li.description, '')) <> '') as zero_catalog,
  (select count(distinct z.id)::int
     from line_items z
     join line_items priced
       on priced.project_id = z.project_id
      and priced.id <> z.id
      and lower(btrim(priced.description)) = lower(btrim(z.description))
      and coalesce(priced.unit_cost, 0) > 0
    where coalesce(z.unit_cost, 0) = 0
      and btrim(coalesce(z.part_number, '')) = ''
      and btrim(coalesce(z.description, '')) <> '') as zero_sibling,
  (select count(distinct li.id)::int
     from line_items li
     join line_items other
       on other.project_id = li.project_id
      and other.id <> li.id
      and lower(btrim(other.description)) = lower(btrim(li.description))
      and lower(btrim(coalesce(other.part_number, ''))) = lower(btrim(coalesce(li.part_number, '')))
      and other.qty = li.qty
      and other.unit_cost = li.unit_cost
      and other.part_list_id is not null
    where li.part_list_id is null) as dup_copy,
  (select count(distinct m.id)::int
     from job_materials m
     join parts p
       on p.part_number <> ''
      and lower(btrim(p.part_number)) = lower(btrim(m.part_number))
      and coalesce(p.unit_cost, 0) > 0
    where coalesce(m.unit_cost, 0) = 0) as zero_on_request
`;

function postgresUrl(env) {
  const url = String(env.DATABASE_URL || "");
  return /^postgres(ql)?:\/\//i.test(url) ? url : "";
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ strict?: boolean }} [opts]
 */
export async function mathDoctor(env, opts = {}) {
  const url = postgresUrl(env);
  if (!url) return { fail: false, text: "" };
  let counts;
  try {
    const pg = (await import("pg")).default;
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const res = await client.query(MATH_COUNT_SQL);
      counts = res.rows[0] || {};
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch {
    return { fail: false, text: "math: database check did not run" };
  }
  const zeroCatalog = Number(counts.zero_catalog) || 0;
  const zeroSibling = Number(counts.zero_sibling) || 0;
  const dupCopy = Number(counts.dup_copy) || 0;
  const zeroOnRequest = Number(counts.zero_on_request) || 0;
  const lines = [
    "math: read-only",
    `math: ${zeroCatalog} description-only $0 line${zeroCatalog === 1 ? "" : "s"} match a priced catalog part`,
    `math: ${zeroSibling} $0 line${zeroSibling === 1 ? "" : "s"} repeat a priced description on the same estimate`,
    `math: ${dupCopy} job line${dupCopy === 1 ? "" : "s"} copied twice from the same source`,
    `math: ${zeroOnRequest} job-material line${zeroOnRequest === 1 ? "" : "s"} at $0 whose catalog part has a price`,
  ];
  const bad = zeroCatalog + zeroSibling + dupCopy + zeroOnRequest > 0;
  return { fail: Boolean(opts.strict && bad), text: lines.join("\n") };
}
