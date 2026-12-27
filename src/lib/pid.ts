import { crokpitMiddleware } from "@/lib/crokpit";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { noteChange } from "@/lib/changelog";
import { getSql, type Sql } from "@/lib/db";
import {
  DEFAULT_TUNING, DRIVERS, RANGES, STEP_HOURS, TUNING_BOUNDS, checkTuning, driverAudit, driversWith,
  processValue, stepPid, tuningAudit, type AuditRow, type PidDriver, type PidState, type PidStep, type PidTuning,
} from "@/lib/pid-core";

export type { PidDriver, PidTuning, PidStep } from "@/lib/pid-core";

export type PidPersonCell = { axis: string; label: string; kind: string; score: number | null };
export type PidPerson = { id: number; name: string; cells: PidPersonCell[] };
export type PidSample = PidStep & { ts: string; tuningVersion: number };
export type PidAudit = AuditRow & { id: number; tuningVersion: number | null; changedBy: string | null; changedAt: string };

export type PidView = {
  tuning: PidTuning & { version: number; setAt: string | null };
  drivers: PidDriver[];
  people: PidPerson[];
  /** What the next scheduled step would produce from the current drivers. Not stored. */
  now: PidStep;
  state: PidState;
  latest: PidSample | null;
  sampleCount: number;
  stepHours: number;
  ready: boolean;
};

type TuningRow = { version: number; sp: number; kp: number; ki: number; kd: number; i_max: number; out_max: number; set_at: string | null };

function rowTuning(r: TuningRow): PidView["tuning"] {
  return {
    version: Number(r.version), sp: Number(r.sp), kp: Number(r.kp), ki: Number(r.ki), kd: Number(r.kd),
    iMax: Number(r.i_max), outMax: Number(r.out_max), setAt: r.set_at ? String(r.set_at) : null,
  };
}

/** Read-only. Falls back to defaults when the v2 tables are not migrated yet (preview builds). */
async function readTuning(sql: Sql): Promise<{ tuning: PidView["tuning"]; ready: boolean }> {
  try {
    const rows = await sql.query<TuningRow>(`select * from pid_tuning order by version desc limit 1`);
    if (rows[0]) return { tuning: rowTuning(rows[0]), ready: true };
    return { tuning: { ...DEFAULT_TUNING, version: 0, setAt: null }, ready: true };
  } catch {
    return { tuning: { ...DEFAULT_TUNING, version: 0, setAt: null }, ready: false };
  }
}

async function readDrivers(sql: Sql): Promise<PidDriver[]> {
  try {
    const rows = await sql.query<{ id: string; magnitude: number }>(`select id, magnitude from pid_knobs`);
    return driversWith(new Map(rows.map((r) => [r.id, Number(r.magnitude)])));
  } catch {
    return driversWith({});
  }
}

type SampleRow = {
  ts: string; pv: number; sp: number; error: number; p: number; i: number; d: number; output: number;
  integral: number; saturated: boolean; tuning_version: number;
};

function rowSample(r: SampleRow): PidSample {
  return {
    ts: new Date(r.ts).toISOString(), pv: Number(r.pv), sp: Number(r.sp), error: Number(r.error), p: Number(r.p),
    i: Number(r.i), d: Number(r.d), output: Number(r.output), saturated: Boolean(r.saturated),
    tuningVersion: Number(r.tuning_version), state: { integral: Number(r.integral), error: Number(r.error) },
  };
}

async function readLatest(sql: Sql): Promise<{ latest: PidSample | null; count: number }> {
  try {
    const rows = await sql.query<SampleRow & { n: number }>(
      `select s.*, (select count(*) from pid_samples)::int as n from pid_samples s order by ts desc limit 1`,
    );
    return { latest: rows[0] ? rowSample(rows[0]) : null, count: rows[0] ? Number(rows[0].n) : 0 };
  } catch {
    return { latest: null, count: 0 };
  }
}

const GLOBAL_AXES: [string, string, string][] = [
  ["desk", "Skill", ""], ["attendance", "Attendance", "floor 80"], ["discipline", "Discipline", "floor 70"],
  ["integrity", "Integrity", "floor 75, hard gate"], ["safety", "Safety", "floor 80, hard gate"], ["effort", "Effort", "floor 55"],
  ["detail", "Detail", "floor 60"], ["ability", "Ability", "floor 45"], ["knowledge", "Knowledge", "floor 40"],
  ["learning", "Learning", "floor 40"], ["solving", "Solving", "floor 45"], ["creativity", "Creativity", "floor 0"],
  ["communication", "Communication", "floor 50"], ["facilitation", "Facilitation", "floor 40"], ["cost", "Cost", "floor 50"],
  ["stability", "Stability", "floor 50"], ["commitment", "Commitment", "floor 55"],
];
const SEAT_AXES: Record<string, [string, string][]> = {
  estimator: [["takeoff", "Takeoff"], ["spec", "Spec"], ["margin", "Margin"], ["bid", "Bid quality"], ["clarity", "Written clarity"]],
  chief_estimator: [["takeoff", "Takeoff"], ["spec", "Spec"], ["margin", "Margin"], ["bid", "Bid quality"], ["clarity", "Written clarity"], ["crew", "Crew output"]],
  owner: [["capital", "Capital"], ["latency", "Decision latency"], ["crew", "Crew output"]],
};
const FIELD_AXES: [string, string][] = [["fix", "First-time fix"], ["install", "Install standard"], ["schedule", "Schedule"], ["changes", "Change orders"]];

/** People and their latest scores. Shown in the People tab only; never part of company output. */
async function readPeople(sql: Sql): Promise<PidPerson[]> {
  try {
    const people = await sql.query<{ id: number; name: string; role: string; assigned: string | null }>(
      `select e.id, e.name, e.role, max(r.role_slug) as assigned
       from employees e left join pid_person_role r on r.person_id = e.id
       group by e.id, e.name, e.role order by e.name limit 24`,
    );
    const scores = new Map<string, number>();
    try {
      const rows = await sql.query<{ person_id: number; axis: string; score: number }>(
        `select distinct on (person_id, axis) person_id, axis, score from pid_person_score
         where score is not null order by person_id, axis, scored_at desc`,
      );
      for (const r of rows) scores.set(`${r.person_id}:${r.axis}`, Number(r.score));
    } catch { /* no scores yet */ }
    const groups = new Map<number, [string, string][]>();
    try {
      const rows = await sql.query<{ id: number; slug: string; label: string }>(
        `select g.employee_id as id, g.group_slug as slug, coalesce(sg.label, g.group_slug) as label
         from employee_groups g left join shop_groups sg on sg.slug = g.group_slug`,
      );
      for (const r of rows) groups.set(Number(r.id), [...(groups.get(Number(r.id)) ?? []), [r.slug, r.label]]);
    } catch { /* no groups yet */ }
    return people.map((p) => {
      const cell = (axis: string, label: string, kind: string): PidPersonCell => ({
        axis, label, kind, score: scores.get(`${p.id}:${axis}`) ?? null,
      });
      const cells = [
        ...GLOBAL_AXES.map(([a, l, f]) => cell(a, l, `Global${f ? `, ${f}` : ""}`)),
        ...(SEAT_AXES[p.role] ?? []).map(([a, l]) => cell(a, l, "Seat")),
        ...(p.assigned === "field" ? FIELD_AXES.map(([a, l]) => cell(a, l, "Field")) : []),
        ...(groups.get(Number(p.id)) ?? []).map(([a, l]) => cell(a, l, "Group")),
      ];
      return { id: Number(p.id), name: p.name || "Unnamed", cells };
    });
  } catch {
    return [];
  }
}

/** Assemble the cockpit view. Only selects. Page views never move the controller. */
export async function readPidView(sql: Sql): Promise<PidView> {
  const [{ tuning, ready }, drivers, people, { latest, count }] = await Promise.all([
    readTuning(sql), readDrivers(sql), readPeople(sql), readLatest(sql),
  ]);
  const state: PidState = latest ? latest.state : { integral: 0, error: null };
  const now = stepPid(state, processValue(drivers), tuning, STEP_HOURS);
  return { tuning, drivers, people, now, state, latest, sampleCount: count, stepHours: STEP_HOURS, ready };
}

/**
 * One scheduled controller step (called by /api/pid-step). The sample is keyed by the
 * hour, so a retry inside the same hour is a no-op: fixed timestep, no double steps.
 */
export async function runPidStep(sql: Sql, at = new Date()) {
  const { tuning, ready } = await readTuning(sql);
  if (!ready) return { ok: false as const, reason: "pid tables not migrated" };
  const drivers = await readDrivers(sql);
  const { latest } = await readLatest(sql);
  const hour = new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000);
  if (latest && new Date(latest.ts).getTime() >= hour.getTime()) return { ok: true as const, stepped: false, ts: latest.ts };
  const s = stepPid(latest ? latest.state : { integral: 0, error: null }, processValue(drivers), tuning, STEP_HOURS);
  const vector = Object.fromEntries(drivers.map((d) => [d.id, d.magnitude]));
  await sql.query(
    `insert into pid_samples (ts, pv, sp, error, p, i, d, output, integral, saturated, tuning_version, drivers)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb) on conflict (ts) do nothing`,
    [hour.toISOString(), s.pv, s.sp, s.error, s.p, s.i, s.d, s.output, s.state.integral, s.saturated, tuning.version, JSON.stringify(vector)],
  );
  return { ok: true as const, stepped: true, ts: hour.toISOString(), output: s.output };
}

async function writeAudit(sql: Sql, rows: AuditRow[], who: string, version: number | null) {
  for (const r of rows) {
    await sql.query(
      `insert into pid_tuning_audit (kind, field, old_value, new_value, tuning_version, note, changed_by)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [r.kind, r.field, r.old_value, r.new_value, version, r.note, who],
    );
  }
}

async function saveTuning(sql: Sql, who: string, next: PidTuning, note: string) {
  const { tuning: prev, ready } = await readTuning(sql);
  if (!ready) throw new Error("The PID tables are not migrated on this build yet.");
  const audit = tuningAudit(prev, next, note);
  if (!audit.length) return prev.version;
  const rows = await sql.query<{ version: number }>(
    `insert into pid_tuning (version, sp, kp, ki, kd, i_max, out_max, note, set_by)
     select coalesce(max(version), 0) + 1, $1, $2, $3, $4, $5, $6, $7, $8 from pid_tuning returning version`,
    [next.sp, next.kp, next.ki, next.kd, next.iMax, next.outMax, note, who],
  );
  const version = Number(rows[0].version);
  await writeAudit(sql, audit, who, version);
  await noteChange(who, "pid", `{who} retuned the PID (v${version}).`);
  return version;
}

export const getPid = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async () => readPidView(await getSql()));

export const getPidHistory = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => z.object({ range: z.enum(["7d", "30d", "90d", "1y"]) }).parse(input))
  .handler(async ({ data }) => {
    const sql = await getSql();
    const days = RANGES[data.range];
    try {
      const rows = await sql.query<SampleRow>(
        `select * from pid_samples where ts >= now() - ($1::int * interval '1 day') order by ts`,
        [days],
      );
      const marks = await sql.query<{ version: number; set_at: string; note: string }>(
        `select version, set_at, note from pid_tuning where version > 1 and set_at >= now() - ($1::int * interval '1 day') order by set_at`,
        [days],
      );
      return {
        samples: rows.map(rowSample),
        marks: marks.map((m) => ({ version: Number(m.version), at: new Date(m.set_at).toISOString(), note: m.note })),
      };
    } catch {
      return { samples: [] as PidSample[], marks: [] as { version: number; at: string; note: string }[] };
    }
  });

export const listPidAudit = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async () => {
    const sql = await getSql();
    try {
      const rows = await sql.query<{ id: number; kind: "tuning" | "driver"; field: string; old_value: number | null; new_value: number; tuning_version: number | null; note: string; changed_by: string | null; changed_at: string; who: string | null }>(
        `select a.*, u.email as who from pid_tuning_audit a left join "user" u on u.id = a.changed_by
         order by a.changed_at desc, a.id desc limit 60`,
      );
      return rows.map((r): PidAudit => ({
        id: Number(r.id), kind: r.kind, field: r.field, old_value: r.old_value == null ? null : Number(r.old_value),
        new_value: Number(r.new_value), note: r.note, tuningVersion: r.tuning_version == null ? null : Number(r.tuning_version),
        changedBy: r.who ?? r.changed_by, changedAt: new Date(r.changed_at).toISOString(),
      }));
    } catch {
      return [] as PidAudit[];
    }
  });

const tuningSchema = z.object({
  sp: z.number().min(TUNING_BOUNDS.sp.min).max(TUNING_BOUNDS.sp.max),
  kp: z.number().min(TUNING_BOUNDS.kp.min).max(TUNING_BOUNDS.kp.max),
  ki: z.number().min(TUNING_BOUNDS.ki.min).max(TUNING_BOUNDS.ki.max),
  kd: z.number().min(TUNING_BOUNDS.kd.min).max(TUNING_BOUNDS.kd.max),
  iMax: z.number().min(TUNING_BOUNDS.iMax.min).max(TUNING_BOUNDS.iMax.max),
  outMax: z.number().min(TUNING_BOUNDS.outMax.min).max(TUNING_BOUNDS.outMax.max),
  note: z.string().max(280).default(""),
});

export const applyPidTuning = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) => tuningSchema.parse(input))
  .handler(async ({ context, data }) => {
    const { note, ...rest } = data;
    const check = checkTuning(rest);
    if (!check.ok) throw new Error(check.errors.join("; "));
    const sql = await getSql();
    await saveTuning(sql, context.userId, check.tuning, note || "Applied");
    return readPidView(sql);
  });

/** Go back to the tuning before the current one. Recorded as a new version. */
export const revertPidTuning = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    const rows = await sql.query<TuningRow>(`select * from pid_tuning order by version desc limit 1 offset 1`);
    if (!rows[0]) throw new Error("There is no earlier tuning to go back to.");
    const prev = rowTuning(rows[0]);
    await saveTuning(sql, context.userId, prev, `Revert to v${prev.version}`);
    return readPidView(sql);
  });

export const resetPidTuning = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }) => {
    const sql = await getSql();
    await saveTuning(sql, context.userId, DEFAULT_TUNING, "Reset to defaults");
    return readPidView(sql);
  });

export const setPidMagnitude = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z.object({ id: z.string().min(1).max(80), magnitude: z.number().min(0).max(10) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const driver = DRIVERS.find((d) => d.id === data.id);
    if (!driver) throw new Error("Unknown driver");
    if (driver.fixed) throw new Error("That driver is fixed. It moves when the business moves, not from this slider.");
    const sql = await getSql();
    const before = (await readDrivers(sql)).find((d) => d.id === data.id)?.magnitude ?? null;
    await sql.query(
      `insert into pid_knobs (id, magnitude) values ($1, $2)
       on conflict (id) do update set magnitude = excluded.magnitude, updated_at = now()`,
      [data.id, data.magnitude],
    );
    try {
      await writeAudit(sql, driverAudit(data.id, before, data.magnitude), context.userId, null);
    } catch { /* audit table not migrated on this build */ }
    return readPidView(sql);
  });

export const setPersonScore = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .validator((input: unknown) =>
    z.object({ personId: z.number().int().positive(), axis: z.string().regex(/^[a-z0-9_-]+$/).max(60), score: z.number().min(0).max(10) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await sql.query(
      `insert into pid_person_score (person_id, axis, score, source, reliability, scored_by, note)
       values ($1, $2, $3, 'desk', 0.5, $4, '')`,
      [data.personId, data.axis, data.score, context.userId],
    );
    await noteChange(context.userId, "pid", `{who} scored a person ${data.score}.`);
    return readPidView(sql);
  });
