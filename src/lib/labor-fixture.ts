/**
 * Screenshot / empty-dev-shop stand-in for Harbor & Pine. Off unless
 * CROK_LABOR_FIXTURE=1, and it only fills a shop that has no assignments yet.
 * Real shops are not touched. Sample rows for a loaded Harbor & Pine shop
 * come from scripts/seed-sample.mjs, not from here.
 */
import type { Query } from "./accounting-core.ts";
import { addDays, isIsoDate, isoWeekday } from "./labor-core.ts";

export async function maybeSeedLaborFixture(q: Query, shopId: string, today: string): Promise<void> {
  if (process.env.CROK_LABOR_FIXTURE !== "1") return;
  if (!isIsoDate(today)) return;
  const ready = await q<{ t: string | null }>(`select to_regclass('resource_assignments')::text as t`);
  if (!ready[0]?.t) return;
  const n = await q<{ n: number }>(`select count(*)::int as n from resource_assignments where shop_id = $1`, [shopId]);
  if (Number(n[0]?.n ?? 0) > 0) return;

  const people: [string, string, string][] = [
    ["fix-owner", "Avery Chen", "owner"],
    ["fix-admin", "Morgan Blake", "admin"],
    ["fix-it-admin", "Riley Nguyen", "it_admin"],
    ["fix-it", "Sam Ortega", "it"],
    ["fix-chief", "Quinn Adler", "chief_estimator"],
    ["fix-est", "Jordan Hale", "estimator"],
    ["fix-foreman", "Casey Ruiz", "foreman"],
    ["fix-dev", "Drew Patel", "developer"],
    ["fix-pm", "Harper Lin", "project_manager"],
  ];
  const ids = new Map<string, number>();
  for (const [userId, name, role] of people) {
    const have = await q<{ id: number }>(
      `select id from employees where shop_id = $1 and user_id = $2`,
      [shopId, userId],
    );
    if (have[0]) {
      ids.set(userId, Number(have[0].id));
      continue;
    }
    const row = await q<{ id: number }>(
      `insert into employees (shop_id, user_id, name, email, role, active)
       values ($1, $2, $3, $4, $5, true) returning id`,
      [shopId, userId, name, `${userId}@sample.invalid`, role],
    );
    ids.set(userId, Number(row[0].id));
  }
  for (const [slug, label] of [
    ["owner", "Owner"],
    ["admin", "Admin"],
    ["it_admin", "IT Admin"],
    ["it", "IT"],
    ["chief_estimator", "Chief Estimator"],
    ["estimator", "Estimator"],
    ["viewer", "Viewer"],
    ["foreman", "Foreman"],
    ["developer", "Developer"],
    ["project_manager", "Project Manager"],
  ] as const) {
    await q(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults)
       values ($1, $2, $3, $4, '{}')
       on conflict (shop_id, slug) do nothing`,
      [shopId, slug, label, slug !== "project_manager"],
    );
  }

  const jobs: [string, string, string][] = [
    ["Cedar Row clinic fit-out", "Cedar Row Medical", "E100"],
    ["Millhouse lobby refresh", "Millhouse Properties", "E200"],
    ["Redbird bay lighting", "Redbird Transit", "E300"],
    ["Westfork hall power", "Westfork Data Hall", "E200"],
    ["Maple Court unit panels", "Maple Court Apartments", "E100"],
    ["Stonebridge sanctuary", "Stonebridge Church", "E400"],
  ];
  const year = today.slice(0, 4);
  const jobIds: number[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const [name, client] = jobs[i];
    const row = await q<{ id: number }>(
      `insert into field_jobs (user_id, shop_id, number, name, client, industry, year)
       values ($1, $1, $2, $3, $4, 'Electrical', $5) returning id`,
      [shopId, `${year}-${String(i + 1).padStart(4, "0")}`, name, client, Number(year)],
    );
    const jobId = Number(row[0].id);
    jobIds.push(jobId);
    await q(
      `insert into job_cost_codes (field_job_id, code, description, sort_order, is_test, created_by)
       values ($1, $2, $3, 1, true, 'fixture')`,
      [jobId, jobs[i][2], "Sample code"],
    );
  }

  const day = (offset: number) => addDays(today, offset);
  const plan: [string, number, number, number, number, string][] = [
    ["fix-foreman", 0, -10, 28, 100, "Rough-in lead"],
    ["fix-foreman", 3, 0, 21, 80, "Also covering the hall"],
    ["fix-pm", 1, -14, 35, 100, "PM on the lobby"],
    ["fix-est", 4, 1, 42, 100, "Panel schedule"],
    ["fix-chief", 2, 7, 49, 100, "Bay lighting"],
    ["fix-owner", 5, 0, 14, 25, "Owner walkthroughs"],
  ];
  for (const [userId, jobIndex, startOff, endOff, pct, note] of plan) {
    const jobId = jobIds[jobIndex];
    await q(
      `insert into resource_assignments (
         shop_id, resource_kind, employee_id, field_job_id, cost_code_id,
         start_date, end_date, allocation_pct, note, is_test, created_by, updated_by
       )
       select $1, 'person', $2, f.id,
              (select id from job_cost_codes where field_job_id = f.id order by id limit 1),
              $3, $4, $5, $6, coalesce((to_jsonb(f) ->> 'is_test')::boolean, false), 'fixture', 'fixture'
         from field_jobs f where f.id = $7 and f.shop_id = $1`,
      [shopId, ids.get(userId), day(startOff), day(endOff), pct, note, jobId],
    );
  }

  const code = await q<{ id: number }>(
    `insert into time_codes (code, name, sort_order) values (40, 'Field', 40)
     on conflict (code) do update set name = excluded.name returning id`,
  );
  const codeId = Number(code[0]?.id ?? 0);
  if (!codeId) return;
  const clock = async (userId: string, offset: number, hours: number, jobIndex: number | null) => {
    await q(
      `insert into time_segments (user_id, work_date, hours, pay, charge, code_id, field_job_id, note)
       values ($1, $2, $3, 'straight', 'job', $4, $5, 'Fixture clock')`,
      [userId, day(offset), hours, codeId, jobIndex == null ? null : jobIds[jobIndex]],
    );
  };
  const weekdayBack = (n: number) => {
    let d = addDays(today, -n);
    for (let i = 0; i < 7; i++) {
      if (isoWeekday(d) <= 5) return d;
      d = addDays(d, -1);
    }
    return d;
  };
  await clock("fix-foreman", 0, 8, 0);
  await q(
    `update time_segments set work_date = $1 where user_id = 'fix-foreman' and note = 'Fixture clock' and field_job_id = $2`,
    [weekdayBack(2), jobIds[0]],
  );
  await clock("fix-est", 0, 5, 5);
  await q(
    `update time_segments set work_date = $1 where user_id = 'fix-est' and note = 'Fixture clock' and field_job_id = $2`,
    [weekdayBack(2), jobIds[5]],
  );
}
