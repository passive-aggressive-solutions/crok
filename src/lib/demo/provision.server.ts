/** Seats a new magic-link visitor in the demo shop with the demo role (never owner/admin). */
import { getSql } from "../db";
import { DEMO_ACCESS, DEMO_RECRUIT_SAMPLE, DEMO_ROLE, DEMO_SHOP_ID } from "./demo-core.ts";

type Sql = Awaited<ReturnType<typeof getSql>>;

export async function provisionDemoVisitor(user: { id: string; email: string; name?: string | null }) {
  const sql = await getSql();
  const email = user.email.trim().toLowerCase();
  const name = (user.name || "").trim() || email.split("@")[0] || "Demo visitor";
  const existing = await sql.query<{ id: number }>(
    `select id from employees where shop_id = $1 and lower(email) = $2 limit 1`,
    [DEMO_SHOP_ID, email],
  );
  let id = existing[0]?.id;
  if (!id) {
    const rows = await sql.query<{ id: number }>(
      `insert into employees (shop_id, user_id, name, email, role, active)
       values ($1, $2, $3, $4, $5, true) returning id`,
      [DEMO_SHOP_ID, user.id, name, email, DEMO_ROLE],
    );
    id = rows[0]?.id;
  } else {
    await sql.query(`update employees set user_id = $1, role = $2, active = true where id = $3`, [user.id, DEMO_ROLE, id]);
  }
  if (!id) return;
  try {
    const { assignDefaultHomeOffice } = await import("../office-locations-core.ts");
    const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as import("../accounting-core.ts").Query;
    await assignDefaultHomeOffice(q, id, DEMO_SHOP_ID, user.id);
  } catch (err) {
    console.warn("[crok-demo] home office skipped:", err instanceof Error ? err.message : err);
  }
  await sql.query(`delete from employee_access where employee_id = $1`, [id]);
  for (const [mod, level] of Object.entries(DEMO_ACCESS)) {
    await sql.query(`insert into employee_access (employee_id, module_id, access) values ($1, $2, $3)`, [id, mod, level]);
  }
  try {
    await seedRecruitFor(sql, id);
  } catch (e) {
    console.warn("[crok-demo] recruit sample skipped:", (e as Error).message);
  }
}

/** Give this visitor their own sample jobs and candidates (they only see jobs they own). Idempotent. */
async function seedRecruitFor(sql: Sql, visitorId: number) {
  const ready = await sql.query<{ a: string | null; b: string | null }>(
    `select to_regclass('recruit_application')::text as a, to_regclass('recruit_scorecard')::text as b`,
  );
  if (!ready[0]?.a || !ready[0]?.b) return;
  const has = await sql.query<{ n: number }>(
    `select count(*)::int as n from recruit_job where shop_id = $1 and owner_employee_id = $2 and is_demo`,
    [DEMO_SHOP_ID, visitorId],
  );
  if ((has[0]?.n ?? 0) > 0) return;
  const stages = await sql.query<{ id: number; name: string }>(`select id, name from recruit_stage where shop_id = $1`, [DEMO_SHOP_ID]);
  const stageId = (n: string) => stages.find((s) => s.name === n)?.id ?? null;
  for (const job of DEMO_RECRUIT_SAMPLE) {
    const [j] = await sql.query<{ id: number }>(
      `insert into recruit_job (shop_id, title, department, location, employment_type, pay_min, pay_max, description, status, owner_employee_id, posted_at, is_demo, created_by)
       values ($1,$2,$3,'Springfield (demo)',$4,$5,$6,$7,'open',$8, now() - interval '7 days', true, 'demo-visitor')
       returning id`,
      [DEMO_SHOP_ID, job.title, job.department, job.employmentType, job.payMin, job.payMax, job.description, visitorId],
    );
    if (!j) continue;
    for (const c of job.candidates) {
      // Candidates are per visitor too, so one visitor's notes never show up for another.
      const [k] = await sql.query<{ id: number }>(
        `insert into recruit_candidate (shop_id, name, email, source, is_demo, created_by) values ($1,$2,$3,$4,true,'demo-visitor') returning id`,
        [DEMO_SHOP_ID, c.name, c.email, c.source],
      );
      const [a] = await sql.query<{ id: number }>(
        `insert into recruit_application (shop_id, job_id, candidate_id, stage_id, rejected_reason) values ($1,$2,$3,$4,$5) returning id`,
        [DEMO_SHOP_ID, j.id, k!.id, stageId(c.stage), c.reason ?? ""],
      );
      if (c.note) {
        await sql.query(`insert into recruit_note (application_id, author_name, body) values ($1, 'Jordan (demo)', $2)`, [a!.id, c.note]);
      }
      if (c.scorecard) {
        const by = await sql.query<{ id: number; name: string }>(`select id, name from employees where shop_id = $1 and email = $2 limit 1`, [DEMO_SHOP_ID, c.scorecard.by]);
        if (by[0]) {
          await sql.query(
            `insert into recruit_scorecard (application_id, employee_id, author_name, rating, recommendation, notes, submitted_at)
             values ($1,$2,$3,$4,$5,$6, now() - interval '1 day') on conflict do nothing`,
            [a!.id, by[0].id, by[0].name, c.scorecard.rating, c.scorecard.recommendation, c.scorecard.notes],
          );
        }
      }
    }
  }
}
