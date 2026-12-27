/**
 * Section schedules stay on the job that owns them. The proposal does not
 * print them. Accepting the estimate copies the rows and points them at the
 * copied sections.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { acceptInside, type AcceptJob } from "./accept-estimate-core.ts";
import { copyAcceptedEstimate } from "./accepted-estimate-lock.ts";
import {
  barsOverlap,
  copyProjectSchedule,
  insertScheduleItem,
  removeScheduleItem,
  scheduleChart,
  scheduleGroups,
  scheduleRollupSummary,
  scheduleRowDates,
  scheduleSummaryLine,
  scheduleTracksPercent,
  showChangeOrders,
  type ScheduleQuery,
} from "./section-schedule-core.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function slice(src: string, start: string): string {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `missing ${start}`);
  const rest = src.slice(at + start.length);
  const next = rest.search(/\nexport (const|async function|function|type|class) /);
  return src.slice(at, next < 0 ? src.length : at + start.length + next);
}

const sections = [{ id: 1, name: "Labor", sortOrder: 0 }];
const rows = [
  { id: 1, name: "Onsite", startOn: "2026-04-01", finishOn: "2026-04-10", estimateSectionId: null },
  { id: 2, name: "Pull", startOn: "2026-04-06", finishOn: "2026-04-12", estimateSectionId: 1 },
  { id: 3, name: "Note", startOn: null, finishOn: null, estimateSectionId: 1 },
];

describe("schedule rollup", () => {
  it("summarizes the earliest start, the latest finish, and the item count", () => {
    assert.deepEqual(scheduleRollupSummary([]), { count: 0, start: null, finish: null });
    assert.equal(scheduleSummaryLine(scheduleRollupSummary([])), "No schedule rows");
    const summary = scheduleRollupSummary(rows);
    assert.deepEqual(summary, { count: 3, start: "2026-04-01", finish: "2026-04-12" });
    assert.equal(scheduleSummaryLine(summary), "2026-04-01 – 2026-04-12 · 3 items");
    assert.equal(
      scheduleSummaryLine({ count: 1, start: "2026-04-01", finish: null }),
      "2026-04-01 – — · 1 item",
    );
    const swapped = scheduleRollupSummary([{ startOn: "2026-05-10", finishOn: "2026-05-01" }]);
    assert.equal(swapped.start, "2026-05-10");
    assert.equal(swapped.finish, "2026-05-01");
    assert.equal(scheduleRollupSummary([{ startOn: "2026-02-31", finishOn: "nope" }]).start, null);
  });

  it("groups general rows and section rows, and draws overlaps on one axis", () => {
    const groups = scheduleGroups(rows, sections);
    assert.deepEqual(
      groups.map((group) => [group.name, group.rows.map((row) => row.name)]),
      [
        ["General", ["Onsite"]],
        ["Labor", ["Pull", "Note"]],
      ],
    );
    const orphan = scheduleGroups(
      [{ id: 9, name: "Loose", startOn: "2026-04-02", finishOn: "2026-04-03", estimateSectionId: 44 }],
      sections,
    );
    assert.equal(orphan[0]?.name, "General");
    const chart = scheduleChart(rows, sections);
    assert.ok(chart);
    assert.equal(chart.start, "2026-04-01");
    assert.equal(chart.finish, "2026-04-12");
    assert.equal(chart.bars.length, 2);
    const onsite = chart.bars.find((bar) => bar.name === "Onsite");
    const pull = chart.bars.find((bar) => bar.name === "Pull");
    assert.ok(onsite && pull);
    assert.equal(barsOverlap(onsite, pull), true);
    assert.equal(barsOverlap({ left: 0, width: 10 }, { left: 80, width: 20 }), false);
    assert.equal(scheduleChart([{ id: 3, name: "Note", startOn: null, finishOn: null, estimateSectionId: null }], []), null);
  });
});

describe("change orders on the estimate desk", () => {
  it("hides change orders on an estimate and shows them on a job", () => {
    assert.equal(showChangeOrders("estimate"), false);
    assert.equal(showChangeOrders("won"), true);
    assert.equal(showChangeOrders("active"), true);
    assert.equal(showChangeOrders("closed"), true);
    const page = read("src/routes/jobs.$ref.tsx");
    const gate = page.indexOf("showChangeOrders(job.status)");
    const changes = page.indexOf("<Changes ");
    const header = page.slice(page.indexOf("function JobHeader"), page.indexOf("function Changes"));
    const rollup = header.indexOf("<ScheduleRollup");
    assert.ok(gate >= 0 && changes > gate && rollup > 0);
    assert.match(page.slice(gate, changes), /showChangeOrders\(job\.status\) \?/);
    assert.match(page, /data-testid="change-orders"/);
    assert.match(page, /data-help="desk-co"/);
    const board = read("src/components/schedule-board.tsx");
    const detail = read("src/components/estimate-detail.tsx");
    assert.match(board, /data-testid="schedule-rollup"/);
    assert.match(board, /data-testid="schedule-rollup-summary"/);
    assert.match(board, /data-testid="schedule-gantt"/);
    assert.match(board, /data-testid="section-schedule"/);
    assert.match(detail, /<SectionSchedule/);
    assert.equal(scheduleTracksPercent("estimate"), false);
    assert.equal(scheduleTracksPercent("won"), true);
    assert.equal(scheduleTracksPercent("active"), true);
    assert.equal(scheduleTracksPercent("closed"), true);
    assert.equal(scheduleRowDates("2026-04-01", "2026-04-12", null), "2026-04-01 → 2026-04-12");
    assert.equal(scheduleRowDates("2026-04-01", null, 15), "2026-04-01 → — · 15%");
    assert.equal((board.match(/scheduleTracksPercent\(job\.status\)/g) ?? []).length, 2);
    assert.equal((board.match(/trackPercent \?/g) ?? []).length, 6);
    assert.match(board, /aria-label="Percent complete"/);
    assert.match(board, /pct: Number\(pct\) \|\| 0/);
    const proposal = read("src/components/proposal-doc.tsx");
    assert.doesNotMatch(proposal, /scheduleTracksPercent|Percent complete/);
    assert.doesNotMatch(board, /\bUTC\b/);
    assert.doesNotMatch(page, /\bUTC\b/);
    assert.doesNotMatch(detail, /\bUTC\b/);
  });

  it("section schedule writes stay scoped and a held estimate cannot change a section row", () => {
    const jobs = read("src/lib/jobs.ts");
    const add = slice(jobs, "export const addSchedule");
    const del = slice(jobs, "export const deleteSchedule");
    assert.match(add, /jobEditMiddleware/);
    assert.match(add, /noteChange/);
    assert.match(add, /insertScheduleItem/);
    assert.match(add, /assertProposalEditable/);
    assert.match(add, /userId: context\.userId/);
    assert.match(add, /projectId: job\.id/);
    assert.doesNotMatch(add, /data\.userId/);
    assert.ok(add.indexOf("assertProposalEditable") < add.indexOf("insertScheduleItem"));
    assert.match(del, /jobEditMiddleware/);
    assert.match(del, /removeScheduleItem/);
    assert.match(del, /assertProposalEditable/);
    assert.match(del, /noteChange/);
    assert.match(del, /userId: context\.userId/);
    assert.match(del, /projectId: job\.id/);
    assert.ok(del.indexOf("assertProposalEditable") < del.indexOf("removeScheduleItem"));
    const sql = read("migrations/0180_schedule_section.sql");
    assert.match(sql, /add column if not exists estimate_section_id/);
    assert.match(sql, /on delete set null/i);
    assert.match(sql, /references estimate_sections/);
    assert.match(sql, /0156 is reserved/);
  });
});

describe("section schedule rows in the database", { concurrency: 1 }, () => {
  let db: import("@electric-sql/pglite").PGlite;
  let q: ScheduleQuery;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite();
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  after(async () => {
    await db.close();
  });

  async function project(number: string, seq: number, userId = "shop"): Promise<number> {
    const rows = await q<{ id: number }>(
      `insert into projects (user_id, year, seq, number, name, client, description, status)
       values ($1, 2026, $2, $3, 'Panel', 'Acme', 'Scope', 'estimate')
       returning id`,
      [userId, seq, number],
    );
    return Number(rows[0]!.id);
  }

  async function section(projectId: number, name: string, userId = "shop"): Promise<number> {
    const rows = await q<{ id: number }>(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
       values ($1, $2, $3, 0, false) returning id`,
      [userId, projectId, name],
    );
    return Number(rows[0]!.id);
  }

  it("adds and deletes a section row for this job and rejects another job's section", async () => {
    const here = await project("E-SCH-1", 41);
    const there = await project("E-SCH-2", 42);
    const labor = await section(here, "Labor");
    const gear = await section(there, "Gear");
    const otherUser = await section(here, "Other shop", "other");
    await insertScheduleItem(q, {
      userId: "shop",
      projectId: here,
      name: "Pull",
      startOn: "2026-04-06",
      finishOn: "2026-04-12",
      pct: 15,
      notes: "crew",
      estimateSectionId: labor,
    });
    await insertScheduleItem(q, {
      userId: "shop",
      projectId: here,
      name: "Onsite",
      startOn: "2026-04-01",
      finishOn: "2026-04-04",
      pct: 0,
      notes: "",
      estimateSectionId: null,
    });
    await assert.rejects(
      insertScheduleItem(q, {
        userId: "shop",
        projectId: here,
        name: "Stolen",
        startOn: null,
        finishOn: null,
        pct: 0,
        notes: "",
        estimateSectionId: gear,
      }),
      /not on this job/,
    );
    await assert.rejects(
      insertScheduleItem(q, {
        userId: "shop",
        projectId: here,
        name: "Wrong shop",
        startOn: null,
        finishOn: null,
        pct: 0,
        notes: "",
        estimateSectionId: otherUser,
      }),
      /not on this job/,
    );
    const stored = await q<{ name: string; user_id: string; project_id: number; estimate_section_id: number | null; start_on: string }>(
      `select name, user_id, project_id, estimate_section_id, start_on::text as start_on
         from schedule_items where project_id = $1 order by name`,
      [here],
    );
    assert.deepEqual(stored.map((row) => row.name), ["Onsite", "Pull"]);
    assert.equal(stored.every((row) => row.user_id === "shop" && Number(row.project_id) === here), true);
    assert.equal(Number(stored.find((row) => row.name === "Pull")?.estimate_section_id), labor);
    assert.equal(stored.find((row) => row.name === "Onsite")?.estimate_section_id, null);
    assert.equal(String(stored.find((row) => row.name === "Pull")?.start_on).slice(0, 10), "2026-04-06");
    const thereCount = await q<{ n: number }>(`select count(*)::int as n from schedule_items where project_id = $1`, [there]);
    assert.equal(Number(thereCount[0]?.n), 0);

    const pull = await q<{ id: number }>(`select id from schedule_items where project_id = $1 and name = 'Pull'`, [here]);
    const pullId = Number(pull[0]!.id);
    assert.equal(await removeScheduleItem(q, { userId: "shop", projectId: there, id: pullId }), 0);
    assert.equal(await removeScheduleItem(q, { userId: "other", projectId: here, id: pullId }), 0);
    const still = await q<{ n: number }>(`select count(*)::int as n from schedule_items where id = $1`, [pullId]);
    assert.equal(Number(still[0]?.n), 1);
    assert.equal(await removeScheduleItem(q, { userId: "shop", projectId: here, id: pullId }), 1);
    const gone = await q<{ n: number }>(`select count(*)::int as n from schedule_items where id = $1`, [pullId]);
    assert.equal(Number(gone[0]?.n), 0);
  });

  it("accept copies section rows onto the job and remaps the section links", async () => {
    const source = await project("E-SCH-3", 43);
    const labor = await section(source, "Labor");
    const gear = await section(source, "Gear");
    await q(`update estimate_sections set description = $2 where id = $1`, [gear, "Gear for this room."]);
    const foreign = await project("E-SCH-4", 44);
    const foreignSection = await section(foreign, "Foreign");
    await insertScheduleItem(q, {
      userId: "shop",
      projectId: source,
      name: "Onsite",
      startOn: "2026-06-01",
      finishOn: "2026-06-02",
      pct: 0,
      notes: "",
      estimateSectionId: null,
    });
    await insertScheduleItem(q, {
      userId: "shop",
      projectId: source,
      name: "Pull",
      startOn: "2026-06-03",
      finishOn: "2026-06-10",
      pct: 20,
      notes: "wire",
      estimateSectionId: labor,
    });
    await insertScheduleItem(q, {
      userId: "shop",
      projectId: source,
      name: "Panel",
      startOn: "2026-06-04",
      finishOn: "2026-06-08",
      pct: 5,
      notes: "",
      estimateSectionId: gear,
    });
    await insertScheduleItem(q, {
      userId: "shop",
      projectId: foreign,
      name: "Stay",
      startOn: null,
      finishOn: null,
      pct: 0,
      notes: "",
      estimateSectionId: foreignSection,
    });

    await q(
      `insert into line_items (user_id, project_id, section, description, qty, unit, unit_cost, sort_order, estimate_section_id)
       values ('shop', $1, 'Labor', 'Pull wire', 1, 'ea', 40, 1, $2)`,
      [source, labor],
    );
    await db.exec("begin");
    let accepted: { jobNumber: string };
    try {
      accepted = await acceptInside(q, {
        projectId: source,
        shopId: "shop",
        userId: "shop",
        actorUserId: "ada",
        industry: "Electrical",
        allocate: async () => ({ seq: 80, number: "000080-2026" }),
        openJob: async (job: AcceptJob) => job.jobNumber,
      });
      await db.exec("commit");
    } catch (err) {
      await db.exec("rollback");
      throw err;
    }
    assert.equal(accepted.jobNumber, "000080-2026");

    const job = await q<{ id: number }>(`select id from projects where source_estimate_id = $1`, [source]);
    const jobId = Number(job[0]!.id);
    const copied = await q<{ name: string; section: string | null; section_id: number | null }>(
      `select si.name, s.name as section, si.estimate_section_id as section_id
         from schedule_items si
         left join estimate_sections s on s.id = si.estimate_section_id
        where si.project_id = $1
        order by si.name`,
      [jobId],
    );
    assert.deepEqual(
      copied.map((row) => [row.name, row.section]),
      [
        ["Onsite", null],
        ["Panel", "Gear"],
        ["Pull", "Labor"],
      ],
    );
    const blurbs = await q<{ name: string; description: string }>(
      `select name, description from estimate_sections where project_id = $1 order by name`,
      [jobId],
    );
    assert.equal(blurbs.find((row) => row.name === "Gear")?.description, "Gear for this room.");
    assert.equal(blurbs.find((row) => row.name === "Labor")?.description, "");
    const jobLabor = Number(copied.find((row) => row.name === "Pull")?.section_id);
    const jobGear = Number(copied.find((row) => row.name === "Panel")?.section_id);
    assert.notEqual(jobLabor, labor);
    assert.notEqual(jobGear, gear);
    assert.equal(copied.find((row) => row.name === "Onsite")?.section_id, null);

    const sourceRows = await q<{ name: string; section_id: number | null }>(
      `select name, estimate_section_id as section_id from schedule_items where project_id = $1 order by name`,
      [source],
    );
    assert.deepEqual(
      sourceRows.map((row) => [row.name, row.section_id == null ? null : Number(row.section_id)]),
      [
        ["Onsite", null],
        ["Panel", gear],
        ["Pull", labor],
      ],
    );
    const foreignRows = await q<{ n: number }>(`select count(*)::int as n from schedule_items where project_id = $1`, [foreign]);
    assert.equal(Number(foreignRows[0]?.n), 1);

    const revision = await copyAcceptedEstimate(q, {
      sourceId: source,
      year: 2026,
      seq: 81,
      number: "E-SCH-5",
      actorUserId: "ada",
    });
    assert.ok(revision);
    const revised = await q<{ name: string; section_id: number | null; section: string | null }>(
      `select si.name, si.estimate_section_id as section_id, s.name as section
         from schedule_items si
         left join estimate_sections s on s.id = si.estimate_section_id
        where si.project_id = $1
        order by si.name`,
      [revision.id],
    );
    assert.equal(revised.find((row) => row.name === "Pull")?.section, "Labor");
    const revisedLabor = Number(revised.find((row) => row.name === "Pull")?.section_id);
    assert.notEqual(revisedLabor, labor);
    assert.notEqual(revisedLabor, jobLabor);

    const partial = await project("E-SCH-6", 46);
    const partialLabor = await section(partial, "Labor");
    const kept = new Map<number, number>([[labor, partialLabor]]);
    await copyProjectSchedule(q, source, partial, kept);
    const partialRows = await q<{ name: string; section_id: number | null }>(
      `select name, estimate_section_id as section_id from schedule_items where project_id = $1 order by name`,
      [partial],
    );
    assert.equal(Number(partialRows.find((row) => row.name === "Pull")?.section_id), partialLabor);
    assert.equal(partialRows.find((row) => row.name === "Panel")?.section_id, null);
    assert.equal(partialRows.find((row) => row.name === "Onsite")?.section_id, null);
  });
});
