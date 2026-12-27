import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ALLOCATE_INCREMENT_SQL,
  assignWonJobNumberWith,
  ESTIMATE_NUMBER_FORWARD,
  ESTIMATE_NUMBER_READ_ONLY,
  PLAIN_ESTIMATE_NUMBER_FORMAT,
  PLAIN_JOB_NUMBER_FORMAT,
  SAVE_ESTIMATE_NUMBER_SQL,
  canEditEstimateNumbers,
  formatEstimateNumber,
  inferShopEstimateFormat,
  inferShopJobFormat,
  nextSeqAfterSave,
  nextSeqFor,
  normalizeEstimateNumberDraft,
  parseEstimateNumber,
  parseJobNumber,
  type EstimateNumberFormat,
} from "./estimate-number-core.ts";

const root = new URL("../..", import.meta.url).pathname;

function formatOf(parsed: NonNullable<ReturnType<typeof parseEstimateNumber>>): EstimateNumberFormat {
  return {
    prefix: parsed.prefix,
    padWidth: parsed.padWidth,
    yearSuffix: parsed.yearSuffix,
    yearSep: parsed.yearSep,
    yearFirst: parsed.yearFirst,
  };
}

describe("estimate number formats", () => {
  it("reads a prefixed year number, a plain number, and a number with no year", () => {
    assert.deepEqual(formatOf(parseEstimateNumber("E-0010-2026")!), {
      prefix: "E-",
      padWidth: 4,
      yearSuffix: true,
      yearSep: "-",
      yearFirst: false,
    });
    assert.equal(parseEstimateNumber("E-0010-2026")!.seq, 10);
    assert.deepEqual(formatOf(parseEstimateNumber("H-0018-2026")!), {
      prefix: "H-",
      padWidth: 4,
      yearSuffix: true,
      yearSep: "-",
      yearFirst: false,
    });
    assert.deepEqual(formatOf(parseEstimateNumber("000111-2026")!), PLAIN_ESTIMATE_NUMBER_FORMAT);
    assert.equal(parseEstimateNumber("000111-2026")!.seq, 111);
    assert.equal(parseEstimateNumber("2026-0001"), null);
    assert.deepEqual(formatOf(parseEstimateNumber("E-0007")!), {
      prefix: "E-",
      padWidth: 4,
      yearSuffix: false,
      yearSep: "-",
      yearFirst: false,
    });
    assert.equal(parseEstimateNumber("H-0004/2026")!.yearSep, "/");
    assert.equal(parseEstimateNumber("E-10-26"), null);
    assert.equal(parseEstimateNumber(""), null);
  });

  it("does not cut a sequence that is wider than the pad", () => {
    const format: EstimateNumberFormat = { prefix: "E-", padWidth: 4, yearSuffix: true, yearSep: "-", yearFirst: false };
    assert.equal(formatEstimateNumber(format, 11, 2026), "E-0011-2026");
    assert.equal(formatEstimateNumber(format, 10000, 2026), "E-10000-2026");
    assert.equal(formatEstimateNumber({ ...PLAIN_ESTIMATE_NUMBER_FORMAT }, 112, 2026), "000112-2026");
    assert.equal(formatEstimateNumber({ prefix: "E-", padWidth: 4, yearSuffix: false, yearSep: "-", yearFirst: false }, 11, 2026), "E-0011");
    assert.equal(formatEstimateNumber({ ...PLAIN_JOB_NUMBER_FORMAT, padWidth: 4 }, 19, 2026), "2026-0019");
    assert.equal(formatEstimateNumber({ prefix: "L", padWidth: 3, yearSuffix: false, yearSep: "-", yearFirst: true }, 2, 2026), "2026-L002");
  });

  it("defaults a shop from its newest number and ignores the stored sequence", () => {
    const shop = inferShopEstimateFormat([
      { number: "E-0025-2025", createdAt: "2025-06-01T00:00:00.000Z", id: 1 },
      { number: "H-0018-2026", createdAt: "2026-01-01T00:00:00.000Z", id: 2 },
      { number: "E-0010-2026", createdAt: "2026-08-01T00:00:00.000Z", id: 3 },
    ]);
    assert.equal(shop.format.prefix, "E-");
    assert.equal(shop.format.padWidth, 4);
    assert.equal(shop.format.yearSuffix, true);
    assert.equal(shop.format.yearSep, "-");
    assert.equal(shop.format.yearFirst, false);
    assert.equal(shop.nextSeq, 26);
    const yearLead = inferShopEstimateFormat([{ number: "2026-0001", createdAt: "2026-08-01T00:00:00.000Z", id: 1 }]);
    assert.deepEqual(yearLead.format, PLAIN_ESTIMATE_NUMBER_FORMAT);
    assert.equal(yearLead.nextSeq, 1);

    const plain = inferShopEstimateFormat([
      { number: "E-0010-2026", createdAt: "2026-01-01T00:00:00.000Z", id: 1 },
      { number: "000111-2026", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
    ]);
    assert.deepEqual(plain.format, PLAIN_ESTIMATE_NUMBER_FORMAT);
    assert.equal(plain.nextSeq, 112);

    const junk = inferShopEstimateFormat([
      { number: "E-0010-2026", createdAt: "2026-01-01T00:00:00.000Z", id: 1 },
      { number: "NOT-A-NUMBER", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
    ]);
    assert.deepEqual(junk.format, PLAIN_ESTIMATE_NUMBER_FORMAT);
    assert.equal(junk.nextSeq, 1);

    const tie = inferShopEstimateFormat([
      { number: "E-0001-2026", createdAt: "2026-08-01T00:00:00.000Z", id: 1 },
      { number: "H-0009-2026", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
    ]);
    assert.equal(tie.format.prefix, "H-");
    assert.equal(tie.nextSeq, 10);
    assert.deepEqual(inferShopEstimateFormat([]).format, PLAIN_ESTIMATE_NUMBER_FORMAT);
  });

  it("steps past a number string the format would reprint", () => {
    const format: EstimateNumberFormat = { prefix: "E-00", padWidth: 2, yearSuffix: true, yearSep: "-", yearFirst: false };
    assert.equal(nextSeqFor(format, ["E-0001-2026"], new Date("2026-10-23T15:00:00Z")), 2);
    const wide = inferShopEstimateFormat(
      [
        { number: "E-10000-2026", createdAt: "2026-01-01T00:00:00.000Z", id: 1 },
        { number: "E-9999-2026", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
      ],
      new Date("2026-10-23T15:00:00Z"),
    );
    assert.equal(wide.format.padWidth, 4);
    assert.equal(wide.nextSeq, 10001);
  });

  it("previews the draft and rejects a bad width or a missing year separator", () => {
    const draft = normalizeEstimateNumberDraft({
      prefix: " E- ",
      padWidth: 4,
      yearSuffix: true,
      yearSep: "-",
      nextSeq: 11,
    });
    assert.equal(draft.ok, true);
    if (!draft.ok) return;
    assert.equal(draft.value.prefix, "E-");
    assert.equal(formatEstimateNumber(draft.value, draft.value.nextSeq, 2026), "E-0011-2026");
    assert.equal(normalizeEstimateNumberDraft({ prefix: "", padWidth: 0, yearSuffix: true, yearSep: "-", nextSeq: 1 }).ok, false);
    assert.equal(
      normalizeEstimateNumberDraft({ prefix: "E-", padWidth: 4, yearSuffix: true, yearSep: "", nextSeq: 1 }).ok,
      false,
    );
    const both = normalizeEstimateNumberDraft({
      prefix: "",
      padWidth: 4,
      yearSuffix: true,
      yearFirst: true,
      yearSep: "-",
      nextSeq: 1,
    });
    assert.equal(both.ok, false);
    const before = normalizeEstimateNumberDraft({
      prefix: "",
      padWidth: 4,
      yearSuffix: false,
      yearFirst: true,
      yearSep: "-",
      nextSeq: 19,
    });
    assert.equal(before.ok, true);
    if (before.ok) assert.equal(formatEstimateNumber(before.value, before.value.nextSeq, 2026), "2026-0019");
  });

  it("accepts a job number with no prefix in either year order", () => {
    const yearFirst = normalizeEstimateNumberDraft({
      prefix: "",
      padWidth: 4,
      yearSuffix: false,
      yearFirst: true,
      yearSep: "-",
      nextSeq: 84,
    });
    assert.equal(yearFirst.ok, true);
    if (!yearFirst.ok) return;
    assert.equal(formatEstimateNumber(yearFirst.value, 84, 2026), "2026-0084");
    assert.equal(parseJobNumber("2026-0084")?.prefix, "");
    assert.equal(parseJobNumber("2026-0084")?.yearFirst, true);
    assert.equal(parseJobNumber("2026-0084")?.seq, 84);

    const yearAfter = normalizeEstimateNumberDraft({
      prefix: "  ",
      padWidth: 4,
      yearSuffix: true,
      yearFirst: false,
      yearSep: "-",
      nextSeq: 84,
    });
    assert.equal(yearAfter.ok, true);
    if (!yearAfter.ok) return;
    assert.equal(yearAfter.value.prefix, "");
    assert.equal(formatEstimateNumber(yearAfter.value, 84, 2026), "0084-2026");
    assert.equal(parseJobNumber("0084-2026")?.prefix, "");
    assert.equal(parseJobNumber("0084-2026")?.yearSuffix, true);
    assert.equal(parseJobNumber("0084-2026")?.yearFirst, false);
    assert.equal(parseJobNumber("0084-2026")?.seq, 84);

    const withPrefix = normalizeEstimateNumberDraft({
      prefix: "J-",
      padWidth: 4,
      yearSuffix: true,
      yearSep: "-",
      nextSeq: 84,
    });
    assert.equal(withPrefix.ok, true);
    if (!withPrefix.ok) return;
    assert.equal(formatEstimateNumber(withPrefix.value, 84, 2026), "J-0084-2026");
    assert.equal(parseJobNumber("J-0084-2026")?.prefix, "J-");
  });

  it("defaults a shop's jobs from the newest job number, including a year at the front", () => {
    const shop = inferShopJobFormat([
      { number: "2026-0001", createdAt: "2026-01-01T00:00:00.000Z", id: 1 },
      { number: "2026-0018", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
    ]);
    assert.equal(shop.format.prefix, "");
    assert.equal(shop.format.padWidth, 4);
    assert.equal(shop.format.yearSuffix, false);
    assert.equal(shop.format.yearFirst, true);
    assert.equal(shop.format.yearSep, "-");
    assert.equal(shop.nextSeq, 19);
    assert.equal(formatEstimateNumber(shop.format, shop.nextSeq, 2026), "2026-0019");

    const letter = inferShopJobFormat([{ number: "2026-L001", createdAt: "2026-08-01T00:00:00.000Z", id: 1 }]);
    assert.equal(letter.format.prefix, "L");
    assert.equal(letter.format.padWidth, 3);
    assert.equal(letter.format.yearFirst, true);
    assert.equal(letter.nextSeq, 2);

    const suffixed = inferShopJobFormat([
      { number: "2026-0001", createdAt: "2026-01-01T00:00:00.000Z", id: 1 },
      { number: "H-0018-2026", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
    ]);
    assert.equal(suffixed.format.prefix, "H-");
    assert.equal(suffixed.format.yearSuffix, true);
    assert.equal(suffixed.format.yearFirst, false);
    assert.equal(suffixed.nextSeq, 19);

    const junk = inferShopJobFormat([
      { number: "2026-0001", createdAt: "2026-01-01T00:00:00.000Z", id: 1 },
      { number: "NOT-A-JOB", createdAt: "2026-08-01T00:00:00.000Z", id: 2 },
    ]);
    assert.deepEqual(junk.format, PLAIN_JOB_NUMBER_FORMAT);
    assert.equal(junk.nextSeq, 1);
    assert.deepEqual(inferShopJobFormat([]).format, PLAIN_JOB_NUMBER_FORMAT);
    assert.equal(parseJobNumber("2026-0001")!.yearFirst, true);
    assert.equal(parseJobNumber("H-0018-2026")!.yearFirst, false);
  });

  it("lets an owner or an admin edit, and nobody else", () => {
    assert.equal(canEditEstimateNumbers({ isOwner: true, role: "estimator" }), true);
    assert.equal(canEditEstimateNumbers({ isOwner: false, role: "owner" }), true);
    assert.equal(canEditEstimateNumbers({ isOwner: false, role: "Admin" }), true);
    assert.equal(canEditEstimateNumbers({ isOwner: false, role: "developer" }), false);
    assert.equal(canEditEstimateNumbers({ isOwner: false, role: "estimator" }), false);
    assert.match(ESTIMATE_NUMBER_READ_ONLY, /owner or an admin/i);
  });
});

describe("the next estimate number never moves backward", () => {
  it("keeps a live counter when the field was not moved, and rejects a lower number", () => {
    assert.equal(nextSeqAfterSave(11, 11, 11), 11);
    assert.equal(nextSeqAfterSave(15, 11, 11), 15);
    assert.equal(nextSeqAfterSave(11, 20, 11), 20);
    assert.equal(nextSeqAfterSave(20, 15, 11), null);
    assert.equal(nextSeqAfterSave(11, 10, 11), null);
    assert.match(ESTIMATE_NUMBER_FORWARD, /only move forward/);
  });
});

describe("allocation does not hand one number to two callers", () => {
  it("a read then a write can duplicate, and a single increment cannot", async () => {
    let next = 1;
    async function racy() {
      const n = next;
      await Promise.resolve();
      next = n + 1;
      return n;
    }
    const duped = await Promise.all([racy(), racy(), racy()]);
    assert.equal(new Set(duped).size, 1);

    let seq = 1;
    let chain = Promise.resolve();
    function atomic() {
      const run = chain.then(() => {
        const n = seq;
        seq = n + 1;
        return n;
      });
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    }
    assert.deepEqual(await Promise.all([atomic(), atomic(), atomic()]), [1, 2, 3]);
  });

  it("the shipped counter is one increment update, not a max(seq) read", () => {
    const server = readFileSync(`${root}src/lib/estimate-number.ts`, "utf8");
    const jobs = readFileSync(`${root}src/lib/jobs.ts`, "utf8");
    const create = jobs.slice(jobs.indexOf("export const createJob"), jobs.indexOf("export const patchJob"));
    assert.match(server, /estimate_number_ensure/);
    assert.match(server, /ALLOCATE_INCREMENT_SQL/);
    assert.match(ALLOCATE_INCREMENT_SQL, /set next_seq = greatest\(/);
    assert.match(ALLOCATE_INCREMENT_SQL, /max\(i\.seq\) \+ 1/);
    assert.match(ALLOCATE_INCREMENT_SQL, /from projects p/);
    assert.match(ALLOCATE_INCREMENT_SQL, /from employees e/);
    assert.match(ALLOCATE_INCREMENT_SQL, /p\.estimate_number/);
    assert.match(ALLOCATE_INCREMENT_SQL, /\) \+ 1/);
    assert.doesNotMatch(ALLOCATE_INCREMENT_SQL, /max\(\s*seq\s*\)/);
    assert.doesNotMatch(server, /max\(seq\)/);
    assert.match(create, /allocateEstimateNumber\(/);
    assert.match(create, /takeNextNumber\(/);
    assert.match(create, /on conflict \(user_id, number\) do nothing/);
    assert.doesNotMatch(create, /max\(seq\)/);
    const field = readFileSync(`${root}src/lib/field-jobs.ts`, "utf8");
    const open = field.slice(field.indexOf("export async function openFieldJob"), field.indexOf("export const listJobYears"));
    assert.match(open, /allocateJobNumber\(/);
    assert.match(open, /takeNextNumber\(/);
    assert.match(open, /and coalesce\(nullif\(btrim\(shop_id\), ''\), user_id\) = \$1/);
    assert.match(open, /on conflict do nothing/);
    assert.doesNotMatch(open, /nextJobNumber\(/);
    assert.doesNotMatch(field, /number like 'J-%'/);
    const accept = readFileSync(`${root}src/lib/accept-estimate.ts`, "utf8");
    assert.match(accept, /sourceRef: estimateNumber/);
    assert.match(accept, /number: jobNumber/);
    assert.match(readFileSync(`${root}src/lib/accept-estimate-core.ts`, "utf8"), /source_estimate_id/);
    assert.doesNotMatch(readFileSync(`${root}src/lib/accept-estimate-core.ts`, "utf8"), /assignWonJobNumberWith\(/);
    assert.match(readFileSync(`${root}src/lib/revisions.ts`, "utf8"), /acceptEstimateOnce\(/);
    assert.match(open, /input\.number/);
    assert.match(readFileSync(`${root}src/lib/estimate-list-core.ts`, "utf8"), /estimate_number ilike/);
    assert.match(readFileSync(`${root}src/lib/jobs.ts`, "utf8"), /readProjectList/);
    assert.match(readFileSync(`${root}src/routes/jobs.$ref.tsx`, "utf8"), /from estimate /);
    const migs = readdirSync(`${root}migrations`).filter((name) => /estimate_number/.test(name));
    assert.deepEqual(migs, ["0127_estimate_number_format.sql"]);
  });
});

describe("a stale counter", () => {
  it("gives the first save the next free number when ten estimates and ten jobs are already past it", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    const estimateFormat: EstimateNumberFormat = {
      prefix: "E-",
      padWidth: 4,
      yearSuffix: true,
      yearSep: "-",
      yearFirst: false,
    };
    const jobFormat: EstimateNumberFormat = {
      prefix: "",
      padWidth: 4,
      yearSuffix: false,
      yearSep: "-",
      yearFirst: true,
    };
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int not null default 2026,
        seq int not null default 1,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create unique index projects_user_number_idx on projects (user_id, number);
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
    `);
    await db.exec(mig);
    const estimateNumbers = Array.from({ length: 10 }, (_, i) => formatEstimateNumber(estimateFormat, i + 1, 2026));
    const jobNumbers = Array.from({ length: 10 }, (_, i) => formatEstimateNumber(jobFormat, i + 1, 2026));
    for (const number of estimateNumbers) {
      await db.query(
        `insert into projects (user_id, year, seq, number, name) values ('shop-stale', 2026, 1, $1, 'old')`,
        [number],
      );
    }
    for (const number of jobNumbers) {
      await db.query(
        `insert into field_jobs (user_id, shop_id, number, name) values ('shop-stale', 'shop-stale', $1, 'old')`,
        [number],
      );
    }
    await db.query(
      `insert into estimate_number_formats (shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq)
       values ('shop-stale', 'estimate', 'E-', 4, true, '-', false, 1),
              ('shop-stale', 'job', '', 4, false, '-', true, 1),
              ('shop-ahead', 'estimate', 'E-', 4, true, '-', false, 50)`,
    );

    const estimateTaken = (await db.query<{ allocated: number | string; prefix: string; pad_width: number; year_suffix: boolean; year_sep: string; year_first: boolean }>(
      ALLOCATE_INCREMENT_SQL,
      ["shop-stale", "estimate"],
    )).rows[0];
    assert.ok(estimateTaken);
    const estimateSeq = Number(estimateTaken.allocated);
    const estimateNumber = formatEstimateNumber(estimateFormat, estimateSeq, 2026);
    assert.equal(estimateNumber, "E-0011-2026");
    const estimateSaved = (await db.query<{ number: string }>(
      `insert into projects (user_id, year, seq, number, name)
       values ('shop-stale', 2026, $2, $1, 'first save')
       on conflict (user_id, number) do nothing
       returning number`,
      [estimateNumber, estimateSeq],
    )).rows;
    assert.deepEqual(estimateSaved.map((row) => row.number), ["E-0011-2026"]);

    const jobTaken = (await db.query<{ allocated: number | string }>(
      ALLOCATE_INCREMENT_SQL,
      ["shop-stale", "job"],
    )).rows[0];
    assert.ok(jobTaken);
    const jobSeq = Number(jobTaken.allocated);
    const jobNumber = formatEstimateNumber(jobFormat, jobSeq, 2026);
    assert.equal(jobNumber, "2026-0011");
    const jobSaved = (await db.query<{ number: string }>(
      `insert into field_jobs (user_id, shop_id, number, name)
       values ('shop-stale', 'shop-stale', $1, 'first save')
       on conflict do nothing
       returning number`,
      [jobNumber],
    )).rows;
    assert.deepEqual(jobSaved.map((row) => row.number), ["2026-0011"]);

    const ahead = (await db.query<{ allocated: number | string }>(
      ALLOCATE_INCREMENT_SQL,
      ["shop-ahead", "estimate"],
    )).rows[0];
    assert.equal(Number(ahead?.allocated), 50);

    const kept = (await db.query<{ number: string }>(
      `select number from projects where user_id = 'shop-stale' and name = 'old' order by number`,
    )).rows.map((row) => row.number);
    assert.deepEqual(kept, estimateNumbers);
    const keptJobs = (await db.query<{ number: string }>(
      `select number from field_jobs where shop_id = 'shop-stale' and name = 'old' order by number`,
    )).rows.map((row) => row.number);
    assert.deepEqual(keptJobs, [...jobNumbers].sort());
    const counters = (await db.query<{ kind: string; next_seq: number | string }>(
      `select kind, next_seq from estimate_number_formats where shop_id = 'shop-stale' order by kind`,
    )).rows;
    assert.equal(Number(counters.find((row) => row.kind === "estimate")?.next_seq), 12);
    assert.equal(Number(counters.find((row) => row.kind === "job")?.next_seq), 12);
    await db.close();
  });

  it("counts a won job number stored only on the estimate, including one owned by the shop's user", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    const jobFormat: EstimateNumberFormat = {
      prefix: "",
      padWidth: 4,
      yearSuffix: false,
      yearSep: "-",
      yearFirst: true,
    };
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int not null default 2026,
        seq int not null default 1,
        number text not null,
        estimate_number text,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default ''
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
    `);
    await db.exec(mig);
    await db.query(`insert into employees (shop_id, user_id) values ('shop-emp', 'owner-emp')`);
    await db.query(
      `insert into field_jobs (user_id, shop_id, number, name) values ('shop-proj', 'shop-proj', '2026-0003', 'field')`,
    );
    await db.query(
      `insert into projects (user_id, number, estimate_number, name) values
         ('shop-proj', '2026-0008', 'E-0001-2026', 'won here'),
         ('shop-proj', 'E-0099-2026', '2026-0012', 'job text on the estimate number'),
         ('owner-emp', '2026-0006', 'E-0003-2026', 'won under the owner'),
         ('shop-ahead-job', '2026-0008', 'E-0001-2026', 'already ahead')`,
    );
    await db.query(
      `insert into estimate_number_formats (shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq)
       values ('shop-proj', 'job', '', 4, false, '-', true, 1),
              ('shop-emp', 'job', '', 4, false, '-', true, 1),
              ('shop-ahead-job', 'job', '', 4, false, '-', true, 50)`,
    );

    async function take(shop: string) {
      const row = (await db.query<{ allocated: number | string }>(ALLOCATE_INCREMENT_SQL, [shop, "job"])).rows[0];
      assert.ok(row);
      return formatEstimateNumber(jobFormat, Number(row.allocated), 2026);
    }

    assert.equal(await take("shop-proj"), "2026-0013");
    assert.equal(await take("shop-emp"), "2026-0007");
    assert.equal(await take("shop-ahead-job"), "2026-0050");
    const kept = (await db.query<{ number: string }>(`select number from projects order by id`)).rows.map((row) => row.number);
    assert.deepEqual(kept, ["2026-0008", "E-0099-2026", "2026-0006", "2026-0008"]);
    const field = (await db.query<{ number: string }>(`select number from field_jobs`)).rows.map((row) => row.number);
    assert.deepEqual(field, ["2026-0003"]);
    await db.close();
  });
});

describe("migration 0127", () => {
  it("infers each shop, keeps old numbers, blocks a backward counter, and survives a race", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    assert.doesNotMatch(mig, /update\s+projects/i);
    assert.doesNotMatch(mig, /update\s+field_jobs/i);
    assert.match(mig, /force row level security/);
    assert.match(mig, /crok\.shop_id/);
    assert.match(mig, /field_jobs_shop_number_uidx/);

    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int not null default 2026,
        seq int not null default 1,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create unique index projects_user_number_idx on projects (user_id, number);
      insert into projects (user_id, year, seq, number, name, created_at) values
        ('shop-e', 2025, 101, 'E-0025-2025', 'older', '2025-06-01T00:00:00Z'),
        ('shop-e', 2026, 18, 'H-0018-2026', 'jobs', '2026-01-01T00:00:00Z'),
        ('shop-e', 2026, 110, 'E-0010-2026', 'newest', '2026-08-01T00:00:00Z'),
        ('shop-plain', 2026, 10, 'E-0010-2026', 'styled', '2026-01-01T00:00:00Z'),
        ('shop-plain', 2026, 111, '000111-2026', 'plain', '2026-08-01T00:00:00Z'),
        ('shop-junk', 2026, 10, 'E-0010-2026', 'readable', '2026-01-01T00:00:00Z'),
        ('shop-junk', 2026, 1, 'NOT-A-NUMBER', 'junk', '2026-08-01T00:00:00Z'),
        ('shop-short', 2026, 7, 'E-0007', 'no year', '2026-08-01T00:00:00Z'),
        ('shop-slash', 2026, 4, 'H-0004/2026', 'slash', '2026-08-01T00:00:00Z'),
        ('shop-tie', 2026, 1, 'E-0001-2026', 'first', '2026-08-01T00:00:00Z'),
        ('shop-tie', 2026, 9, 'H-0009-2026', 'later id', '2026-08-01T00:00:00Z'),
        ('shop-wide', 2026, 1, 'E-10000-2026', 'wide', '2026-01-01T00:00:00Z'),
        ('shop-wide', 2026, 9999, 'E-9999-2026', 'latest', '2026-08-01T00:00:00Z'),
        ('shop-other', 2026, 10, 'E-0010-2026', 'same text', '2026-08-01T00:00:00Z');
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
      insert into field_jobs (user_id, shop_id, number, name, created_at) values
        ('shop-job', 'shop-job', '2026-0001', 'older', '2026-01-01T00:00:00Z'),
        ('shop-job', 'shop-job', '2026-0018', 'newest', '2026-08-01T00:00:00Z'),
        ('shop-job-h', 'shop-job-h', '2026-0001', 'old style', '2026-01-01T00:00:00Z'),
        ('shop-job-h', 'shop-job-h', 'H-0018-2026', 'newest suffix', '2026-08-01T00:00:00Z'),
        ('shop-job-junk', 'shop-job-junk', '2026-0001', 'old', '2026-01-01T00:00:00Z'),
        ('shop-job-junk', 'shop-job-junk', 'NOT-A-JOB', 'junk', '2026-08-01T00:00:00Z'),
        ('shop-job-l', 'shop-job-l', '2026-L001', 'letter', '2026-08-01T00:00:00Z');
    `);
    const before = (await db.query<{ user_id: string; seq: number; number: string }>(
      `select user_id, seq, number from projects order by user_id, id`,
    )).rows;
    const jobsBefore = (await db.query<{ shop_id: string | null; number: string }>(
      `select shop_id, number from field_jobs order by id`,
    )).rows;

    await db.exec(mig);

    const after = (await db.query<{ user_id: string; seq: number; number: string }>(
      `select user_id, seq, number from projects order by user_id, id`,
    )).rows;
    assert.deepEqual(after, before);
    const jobsAfter = (await db.query<{ shop_id: string | null; number: string }>(
      `select shop_id, number from field_jobs order by id`,
    )).rows;
    assert.deepEqual(jobsAfter, jobsBefore);

    const formats = (await db.query<{
      shop_id: string;
      prefix: string;
      pad_width: number;
      year_suffix: boolean;
      year_sep: string;
      year_first: boolean;
      next_seq: number | string;
    }>(`select shop_id, prefix, pad_width, year_suffix, year_sep, year_first, next_seq
          from estimate_number_formats where kind = 'estimate' order by shop_id`)).rows;
    const byShop = Object.fromEntries(formats.map((row) => [row.shop_id, row]));
    assert.equal(byShop["shop-e"]?.prefix, "E-");
    assert.equal(Number(byShop["shop-e"]?.pad_width), 4);
    assert.equal(byShop["shop-e"]?.year_suffix, true);
    assert.equal(byShop["shop-e"]?.year_sep, "-");
    assert.equal(Number(byShop["shop-e"]?.next_seq), 26);
    assert.equal(byShop["shop-plain"]?.prefix, "");
    assert.equal(Number(byShop["shop-plain"]?.pad_width), 6);
    assert.equal(byShop["shop-plain"]?.year_suffix, true);
    assert.equal(Number(byShop["shop-plain"]?.next_seq), 112);
    assert.equal(byShop["shop-junk"]?.prefix, "");
    assert.equal(Number(byShop["shop-junk"]?.pad_width), 6);
    assert.equal(Number(byShop["shop-junk"]?.next_seq), 1);
    assert.equal(byShop["shop-short"]?.year_suffix, false);
    assert.equal(byShop["shop-short"]?.prefix, "E-");
    assert.equal(Number(byShop["shop-short"]?.next_seq), 8);
    assert.equal(byShop["shop-slash"]?.year_sep, "/");
    assert.equal(Number(byShop["shop-slash"]?.next_seq), 5);
    assert.equal(byShop["shop-tie"]?.prefix, "H-");
    assert.equal(Number(byShop["shop-tie"]?.next_seq), 10);
    assert.equal(Number(byShop["shop-wide"]?.next_seq), 10001);
    assert.equal(Number(byShop["shop-other"]?.next_seq), 11);
    assert.equal(byShop["shop-e"]?.year_first, false);

    const jobs = (await db.query<{
      shop_id: string;
      prefix: string;
      pad_width: number;
      year_suffix: boolean;
      year_sep: string;
      year_first: boolean;
      next_seq: number | string;
    }>(`select shop_id, prefix, pad_width, year_suffix, year_sep, year_first, next_seq
          from estimate_number_formats where kind = 'job' order by shop_id`)).rows;
    const byJob = Object.fromEntries(jobs.map((row) => [row.shop_id, row]));
    assert.equal(byJob["shop-job"]?.prefix, "");
    assert.equal(Number(byJob["shop-job"]?.pad_width), 4);
    assert.equal(byJob["shop-job"]?.year_suffix, false);
    assert.equal(byJob["shop-job"]?.year_first, true);
    assert.equal(byJob["shop-job"]?.year_sep, "-");
    assert.equal(Number(byJob["shop-job"]?.next_seq), 19);
    assert.equal(byJob["shop-job-h"]?.prefix, "H-");
    assert.equal(byJob["shop-job-h"]?.year_suffix, true);
    assert.equal(byJob["shop-job-h"]?.year_first, false);
    assert.equal(Number(byJob["shop-job-h"]?.next_seq), 19);
    assert.equal(byJob["shop-job-junk"]?.prefix, "");
    assert.equal(Number(byJob["shop-job-junk"]?.pad_width), 6);
    assert.equal(byJob["shop-job-junk"]?.year_first, true);
    assert.equal(byJob["shop-job-junk"]?.year_suffix, false);
    assert.equal(Number(byJob["shop-job-junk"]?.next_seq), 1);
    assert.equal(byJob["shop-job-l"]?.prefix, "L");
    assert.equal(Number(byJob["shop-job-l"]?.pad_width), 3);
    assert.equal(byJob["shop-job-l"]?.year_first, true);
    assert.equal(Number(byJob["shop-job-l"]?.next_seq), 2);

    const samples = ["E-0010-2026", "H-0018-2026", "000111-2026", "E-0007", "H-0004/2026", "E-10-26", "E-10000-2026"];
    for (const sample of samples) {
      const sqlRows = (await db.query<{ prefix: string; pad_width: number; year_suffix: boolean; year_sep: string; seq: number | string }>(
        `select prefix, pad_width, year_suffix, year_sep, seq from estimate_number_infer($1)`,
        [sample],
      )).rows;
      const parsed = parseEstimateNumber(sample);
      if (!parsed) {
        assert.equal(sqlRows.length, 0, sample);
        continue;
      }
      assert.equal(sqlRows.length, 1, sample);
      assert.equal(sqlRows[0]!.prefix, parsed.prefix, sample);
      assert.equal(Number(sqlRows[0]!.pad_width), parsed.padWidth, sample);
      assert.equal(sqlRows[0]!.year_suffix, parsed.yearSuffix, sample);
      assert.equal(sqlRows[0]!.year_sep, parsed.yearSep, sample);
      assert.equal(Number(sqlRows[0]!.seq), parsed.seq, sample);
    }
    const wideText = (await db.query<{ n: string }>(
      `select estimate_number_text('E-', 4, true, '-', 10000, 2026) as n`,
    )).rows[0]?.n;
    assert.equal(wideText, "E-10000-2026");
    const jobText = (await db.query<{ n: string }>(
      `select estimate_number_text('', 4, false, '-', 19, 2026, true) as n`,
    )).rows[0]?.n;
    assert.equal(jobText, "2026-0019");
    const yearSeq = (await db.query<{ n: string }>(
      `select estimate_number_text('', 4, false, '-', 84, 2026, true) as n`,
    )).rows[0]?.n;
    assert.equal(yearSeq, "2026-0084");
    const seqYear = (await db.query<{ n: string }>(
      `select estimate_number_text('', 4, true, '-', 84, 2026, false) as n`,
    )).rows[0]?.n;
    assert.equal(seqYear, "0084-2026");

    const jobSamples = ["2026-0001", "2026-0018", "2026-L001", "H-0018-2026", "2026-000001", "NOT-A-JOB", "J-0001", "2026-0084", "0084-2026"];
    for (const sample of jobSamples) {
      const sqlRows = (await db.query<{
        prefix: string;
        pad_width: number;
        year_suffix: boolean;
        year_sep: string;
        year_first: boolean;
        seq: number | string;
      }>(
        `select prefix, pad_width, year_suffix, year_sep, year_first, seq from job_number_infer($1)`,
        [sample],
      )).rows;
      const parsed = parseJobNumber(sample);
      if (!parsed) {
        assert.equal(sqlRows.length, 0, sample);
        continue;
      }
      assert.equal(sqlRows.length, 1, sample);
      assert.equal(sqlRows[0]!.prefix, parsed.prefix, sample);
      assert.equal(Number(sqlRows[0]!.pad_width), parsed.padWidth, sample);
      assert.equal(sqlRows[0]!.year_suffix, parsed.yearSuffix, sample);
      assert.equal(sqlRows[0]!.year_sep, parsed.yearSep, sample);
      assert.equal(sqlRows[0]!.year_first, parsed.yearFirst, sample);
      assert.equal(Number(sqlRows[0]!.seq), parsed.seq, sample);
    }

    await db.exec(mig);
    const rerun = (await db.query<{ next_seq: number | string }>(
      `select next_seq from estimate_number_formats where shop_id = 'shop-e' and kind = 'estimate'`,
    )).rows[0];
    assert.equal(Number(rerun?.next_seq), 26);
    const jobRerun = (await db.query<{ next_seq: number | string }>(
      `select next_seq from estimate_number_formats where shop_id = 'shop-job' and kind = 'job'`,
    )).rows[0];
    assert.equal(Number(jobRerun?.next_seq), 19);

    await assert.rejects(
      db.query(`update estimate_number_formats set next_seq = next_seq - 1 where shop_id = 'shop-e'`),
      /only move forward/,
    );
    const still = Number((await db.query<{ next_seq: number | string }>(
      `select next_seq from estimate_number_formats where shop_id = 'shop-e'`,
    )).rows[0]?.next_seq);
    assert.equal(still, 26);

    const kept = (await db.query<{ prefix: string; next_seq: number | string }>(
      SAVE_ESTIMATE_NUMBER_SQL,
      ["shop-e", "estimate", "H-", 4, true, "-", false, 26, 26],
    )).rows[0];
    assert.equal(kept?.prefix, "H-");
    assert.equal(Number(kept?.next_seq), 26);
    const blocked = (await db.query(SAVE_ESTIMATE_NUMBER_SQL, ["shop-e", "estimate", "E-", 4, true, "-", false, 10, 11])).rows;
    assert.equal(blocked.length, 0);
    const unchanged = (await db.query<{ prefix: string; next_seq: number | string }>(
      `select prefix, next_seq from estimate_number_formats where shop_id = 'shop-e' and kind = 'estimate'`,
    )).rows[0];
    assert.equal(unchanged?.prefix, "H-");
    assert.equal(Number(unchanged?.next_seq), 26);
    const forward = (await db.query<{ next_seq: number | string }>(
      SAVE_ESTIMATE_NUMBER_SQL,
      ["shop-e", "estimate", "H-", 4, true, "-", false, 40, 26],
    )).rows[0];
    assert.equal(Number(forward?.next_seq), 40);

    const jobBlocked = (await db.query(SAVE_ESTIMATE_NUMBER_SQL, ["shop-job", "job", "", 4, false, "-", true, 10, 19])).rows;
    assert.equal(jobBlocked.length, 0);
    const jobKept = (await db.query<{ year_first: boolean; next_seq: number | string }>(
      SAVE_ESTIMATE_NUMBER_SQL,
      ["shop-job", "job", "", 4, false, "-", true, 19, 19],
    )).rows[0];
    assert.equal(jobKept?.year_first, true);
    assert.equal(Number(jobKept?.next_seq), 19);

    const raced = await Promise.all(
      Array.from({ length: 8 }, () => db.query<{ allocated: number | string }>(ALLOCATE_INCREMENT_SQL, ["shop-e", "estimate"])),
    );
    const allocated = raced.map((result) => Number(result.rows[0]?.allocated)).sort((a, b) => a - b);
    assert.deepEqual(allocated, [40, 41, 42, 43, 44, 45, 46, 47]);
    const jobRaced = await Promise.all(
      Array.from({ length: 4 }, () => db.query<{ allocated: number | string }>(ALLOCATE_INCREMENT_SQL, ["shop-job", "job"])),
    );
    const jobAllocated = jobRaced.map((result) => Number(result.rows[0]?.allocated)).sort((a, b) => a - b);
    assert.deepEqual(jobAllocated, [19, 20, 21, 22]);
    const estimateUntouched = (await db.query<{ next_seq: number | string }>(
      `select next_seq from estimate_number_formats where shop_id = 'shop-e' and kind = 'estimate'`,
    )).rows[0];
    assert.equal(Number(estimateUntouched?.next_seq), 48);
    const index = (await db.query<{ indexname: string }>(
      `select indexname from pg_indexes where indexname = 'field_jobs_shop_number_uidx'`,
    )).rows;
    assert.equal(index.length, 1);
    await assert.rejects(
      db.query(`insert into field_jobs (user_id, shop_id, number, name) values ('shop-job', 'shop-job', '2026-0018', 'dup')`),
      /duplicate key/,
    );

    const flags = (await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relrowsecurity, relforcerowsecurity from pg_class where relname = 'estimate_number_formats'`,
    )).rows[0];
    assert.equal(flags?.relrowsecurity, true);
    assert.equal(flags?.relforcerowsecurity, true);

    await db.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'crok_estimate_number_rls') then
          create role crok_estimate_number_rls nologin nosuperuser nobypassrls;
        end if;
      end $$;
    `);
    await db.exec(`grant usage on schema public to crok_estimate_number_rls`);
    await db.exec(`grant select, insert, update, delete on estimate_number_formats to crok_estimate_number_rls`);
    await db.exec(`grant select on projects to crok_estimate_number_rls`);
    await db.exec(`grant select on field_jobs to crok_estimate_number_rls`);
    await db.exec(`grant select on employees to crok_estimate_number_rls`);
    await db.exec(`grant execute on function estimate_number_ensure(text) to crok_estimate_number_rls`);
    await db.exec(`grant execute on function estimate_number_infer(text) to crok_estimate_number_rls`);
    await db.exec(`grant execute on function estimate_number_text(text, int, boolean, text, bigint, int, boolean) to crok_estimate_number_rls`);
    await db.exec(`grant execute on function job_number_ensure(text) to crok_estimate_number_rls`);
    await db.exec(`grant execute on function job_number_infer(text) to crok_estimate_number_rls`);

    try {
      await db.exec(`set role crok_estimate_number_rls`);
      await db.query(`select set_config('crok.shop_id', 'shop-other', false), set_config('crok.user_id', 'ada', false)`);
      const seen = (await db.query<{ shop_id: string }>(`select shop_id from estimate_number_formats`)).rows;
      assert.deepEqual(seen.map((row) => row.shop_id), ["shop-other"]);
      await assert.rejects(
        db.query(`insert into estimate_number_formats (shop_id) values ('shop-e')`),
        /row-level security/,
      );
      const hidden = (await db.query(`update estimate_number_formats set prefix = 'NO-' where shop_id = 'shop-plain' returning shop_id`)).rows;
      assert.equal(hidden.length, 0);
      const own = (await db.query<{ allocated: number | string }>(ALLOCATE_INCREMENT_SQL, ["shop-other", "estimate"])).rows[0];
      assert.equal(Number(own?.allocated), 11);
      await db.query(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
      assert.equal((await db.query(`select shop_id from estimate_number_formats`)).rows.length, 0);
      await assert.rejects(
        db.query(`insert into estimate_number_formats (shop_id) values ('shop-other')`),
        /row-level security/,
      );
    } finally {
      await db.exec(`reset role`);
      await db.exec(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
    }

    const other = (await db.query<{ prefix: string; next_seq: number | string }>(
      `select prefix, next_seq from estimate_number_formats where shop_id = 'shop-plain' and kind = 'estimate'`,
    )).rows[0];
    assert.equal(other?.prefix, "");
    assert.equal(Number(other?.next_seq), 112);
    await db.close();
  });

  it("leaves a repeated job number in place and skips the stricter unique index", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    await db.exec(`
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
      insert into field_jobs (user_id, shop_id, number, name) values
        ('shop-dup', 'shop-dup', '2026-0001', 'one'),
        ('shop-dup', 'shop-dup', '2026-0001', 'two');
    `);
    await db.exec(mig);
    const numbers = (await db.query<{ number: string }>(`select number from field_jobs order by id`)).rows;
    assert.deepEqual(numbers.map((row) => row.number), ["2026-0001", "2026-0001"]);
    const index = (await db.query(`select indexname from pg_indexes where indexname = 'field_jobs_shop_number_uidx'`)).rows;
    assert.equal(index.length, 0);
    const format = (await db.query<{ next_seq: number | string; year_first: boolean }>(
      `select next_seq, year_first from estimate_number_formats where shop_id = 'shop-dup' and kind = 'job'`,
    )).rows[0];
    assert.equal(format?.year_first, true);
    assert.equal(Number(format?.next_seq), 2);
    await db.close();
  });

  it("re-applies as the app role after the migration row is removed", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    const noForceAt = mig.toLowerCase().indexOf("no force row level security");
    const seedAt = mig.indexOf("perform estimate_number_ensure");
    const forceAt = mig.toLowerCase().lastIndexOf("alter table estimate_number_formats force row level security");
    assert.ok(noForceAt > 0 && seedAt > noForceAt && forceAt > seedAt);
    assert.match(mig, /on conflict \(shop_id, kind\) do nothing/);
    assert.match(mig, /create table if not exists estimate_number_formats/);

    await db.exec(`
      create table _migrations (
        name text primary key,
        applied_at timestamptz not null default now()
      );
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'crok') then
          create role crok nologin nosuperuser nobypassrls;
        end if;
      end $$;
    `);
    await db.exec(`grant usage, create on schema public to crok`);
    await db.exec(`set role crok`);
    try {
      await db.exec(`
        create table projects (
          id serial primary key,
          user_id text not null,
          year int not null default 2026,
          seq int not null default 1,
          number text not null,
          name text not null default '',
          created_at timestamptz not null default now()
        );
        insert into projects (user_id, year, seq, number, name, created_at) values
          ('shop-e', 2026, 10, 'E-0010-2026', 'newest', '2026-08-01T00:00:00Z');
        create table field_jobs (
          id serial primary key,
          user_id text not null,
          shop_id text,
          number text not null,
          name text not null default '',
          created_at timestamptz not null default now()
        );
        insert into field_jobs (user_id, shop_id, number, name, created_at) values
          ('shop-job', 'shop-job', '2026-0018', 'newest', '2026-08-01T00:00:00Z');
      `);
      await db.exec(mig);
    } finally {
      await db.exec(`reset role`);
    }
    await db.exec(`insert into _migrations (name) values ('0127_estimate_number_format.sql')`);

    await db.exec(`
      update estimate_number_formats
         set prefix = 'ZZ-', next_seq = next_seq + 7
       where shop_id = 'shop-e' and kind = 'estimate'
    `);
    await db.exec(`
      update estimate_number_formats
         set next_seq = next_seq + 3
       where shop_id = 'shop-job' and kind = 'job'
    `);
    const before = (await db.query<{
      shop_id: string;
      kind: string;
      prefix: string;
      pad_width: number;
      year_suffix: boolean;
      year_sep: string;
      year_first: boolean;
      next_seq: number | string;
    }>(`select shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq
          from estimate_number_formats order by kind, shop_id`)).rows;
    assert.equal(before.length, 2);
    assert.equal(before.find((row) => row.shop_id === "shop-e")?.prefix, "ZZ-");
    assert.equal(Number(before.find((row) => row.shop_id === "shop-e")?.next_seq), 18);
    assert.equal(Number(before.find((row) => row.shop_id === "shop-job")?.next_seq), 22);

    await db.exec(`delete from _migrations where name = '0127_estimate_number_format.sql'`);
    assert.equal((await db.query(`select name from _migrations`)).rows.length, 0);

    await db.exec(`set role crok`);
    try {
      await db.exec(mig);
    } finally {
      await db.exec(`reset role`);
    }

    const after = (await db.query<{
      shop_id: string;
      kind: string;
      prefix: string;
      pad_width: number;
      year_suffix: boolean;
      year_sep: string;
      year_first: boolean;
      next_seq: number | string;
    }>(`select shop_id, kind, prefix, pad_width, year_suffix, year_sep, year_first, next_seq
          from estimate_number_formats order by kind, shop_id`)).rows;
    assert.deepEqual(
      after.map((row) => ({ ...row, pad_width: Number(row.pad_width), next_seq: Number(row.next_seq) })),
      before.map((row) => ({ ...row, pad_width: Number(row.pad_width), next_seq: Number(row.next_seq) })),
    );
    const projects = (await db.query<{ number: string }>(`select number from projects`)).rows;
    assert.deepEqual(projects.map((row) => row.number), ["E-0010-2026"]);
    const jobs = (await db.query<{ number: string }>(`select number from field_jobs`)).rows;
    assert.deepEqual(jobs.map((row) => row.number), ["2026-0018"]);
    const flags = (await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relrowsecurity, relforcerowsecurity from pg_class where relname = 'estimate_number_formats'`,
    )).rows[0];
    assert.equal(flags?.relrowsecurity, true);
    assert.equal(flags?.relforcerowsecurity, true);
    await db.close();
  });
});

describe("migration 0128", () => {
  it("removes unused number formats that are not a shop, and leaves field jobs with no shop in place", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0128_number_format_shop_cleanup.sql`, "utf8");
    assert.doesNotMatch(mig, /delete\s+from\s+field_jobs/i);
    assert.match(mig, /has no shop and was left in place/);
    assert.match(mig, /no force row level security/);
    assert.match(mig, /force row level security/);
    const noForce = mig.toLowerCase().indexOf("no force row level security");
    const deleted = mig.toLowerCase().indexOf("delete from estimate_number_formats");
    const force = mig.toLowerCase().lastIndexOf("force row level security");
    assert.ok(noForce > 0 && deleted > noForce && force > deleted);

    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        number text not null,
        name text not null default ''
      );
      create table field_jobs (
        id serial primary key,
        user_id text,
        shop_id text,
        number text not null,
        name text not null default ''
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
      create table company (
        id int primary key,
        shop_id text
      );
      create table shop_roles (
        id serial primary key,
        shop_id text
      );
      create table estimate_number_formats (
        shop_id text not null,
        kind text not null,
        prefix text not null default '',
        pad_width int not null default 6,
        year_suffix boolean not null default false,
        year_sep text not null default '-',
        year_first boolean not null default false,
        next_seq bigint not null default 1,
        primary key (shop_id, kind)
      );
      insert into estimate_number_formats (shop_id, kind, next_seq) values ('user-unused', 'estimate', 1);
      insert into field_jobs (user_id, shop_id, number, name) values
        ('someone', null, '2026-0001', 'orphan'),
        ('blank', '  ', '2026-0002', 'blank shop');
    `);

    await db.exec(mig);
    const untouched = (await db.query<{ shop_id: string; kind: string; next_seq: number | string }>(
      `select shop_id, kind, next_seq from estimate_number_formats order by shop_id, kind`,
    )).rows;
    assert.deepEqual(
      untouched.map((row) => ({ ...row, next_seq: Number(row.next_seq) })),
      [{ shop_id: "user-unused", kind: "estimate", next_seq: 1 }],
    );

    await db.exec(`
      insert into employees (shop_id, user_id) values ('real-shop', 'owner-user');
      insert into company (id, shop_id) values (1, 'company-shop');
      insert into shop_roles (shop_id) values ('role-shop');
      insert into projects (user_id, number, name) values ('user-has-project', 'E-0001-2026', 'kept');
      insert into field_jobs (user_id, shop_id, number, name) values
        ('user-has-job', null, 'J-1', 'used by user'),
        ('x', 'user-has-job-shop', 'J-2', 'used by shop');
      insert into estimate_number_formats (shop_id, kind, next_seq) values
        ('real-shop', 'estimate', 1),
        ('company-shop', 'job', 1),
        ('role-shop', 'estimate', 1),
        ('user-unused', 'job', 1),
        ('user-bumped', 'estimate', 5),
        ('user-has-project', 'estimate', 1),
        ('user-has-job', 'job', 1),
        ('user-has-job-shop', 'job', 1);
    `);
    const jobsBefore = (await db.query<{ user_id: string | null; shop_id: string | null; number: string; name: string }>(
      `select user_id, shop_id, number, name from field_jobs order by id`,
    )).rows;

    await db.exec(mig);
    await db.exec(mig);

    const formats = (await db.query<{ shop_id: string; kind: string; next_seq: number | string }>(
      `select shop_id, kind, next_seq from estimate_number_formats order by shop_id, kind`,
    )).rows.map((row) => ({ shop_id: row.shop_id, kind: row.kind, next_seq: Number(row.next_seq) }));
    assert.deepEqual(formats, [
      { shop_id: "company-shop", kind: "job", next_seq: 1 },
      { shop_id: "real-shop", kind: "estimate", next_seq: 1 },
      { shop_id: "role-shop", kind: "estimate", next_seq: 1 },
      { shop_id: "user-bumped", kind: "estimate", next_seq: 5 },
      { shop_id: "user-has-job", kind: "job", next_seq: 1 },
      { shop_id: "user-has-job-shop", kind: "job", next_seq: 1 },
      { shop_id: "user-has-project", kind: "estimate", next_seq: 1 },
    ]);
    const jobsAfter = (await db.query<{ user_id: string | null; shop_id: string | null; number: string; name: string }>(
      `select user_id, shop_id, number, name from field_jobs order by id`,
    )).rows;
    assert.deepEqual(jobsAfter, jobsBefore);
    const flags = (await db.query<{ relforcerowsecurity: boolean }>(
      `select relforcerowsecurity from pg_class where relname = 'estimate_number_formats'`,
    )).rows[0];
    assert.equal(flags?.relforcerowsecurity, true);
    await db.close();
  });
});

describe("marking an estimate won", () => {
  it("assigns one job number, keeps the estimate number, and does not assign again", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const mig = readFileSync(`${root}migrations/0127_estimate_number_format.sql`, "utf8");
    await db.exec(`
      create table projects (
        id serial primary key,
        user_id text not null,
        year int not null default 2026,
        seq int not null default 1,
        number text not null,
        name text not null default '',
        status text not null default 'estimate',
        created_at timestamptz not null default now()
      );
      create unique index projects_user_number_idx on projects (user_id, number);
      insert into projects (user_id, year, seq, number, name, status, created_at) values
        ('shop-won', 2026, 10, 'E-0010-2026', 'open', 'estimate', '2026-08-01T00:00:00Z'),
        ('shop-won', 2026, 11, 'E-0011-2026', 'second', 'estimate', '2026-08-02T00:00:00Z'),
        ('shop-won', 2026, 4, 'H-0004-2026', 'already won', 'won', '2026-01-01T00:00:00Z');
      create table field_jobs (
        id serial primary key,
        user_id text not null,
        shop_id text,
        number text not null,
        name text not null default '',
        created_at timestamptz not null default now()
      );
      create table employees (
        id serial primary key,
        shop_id text,
        user_id text
      );
    `);
    const before = (await db.query<{ number: string; status: string }>(
      `select number, status from projects where name = 'already won'`,
    )).rows[0];
    await db.exec(mig);
    const kept = (await db.query<{ number: string; status: string; estimate_number: string | null }>(
      `select number, status, estimate_number from projects where name = 'already won'`,
    )).rows[0];
    assert.equal(kept?.number, before?.number);
    assert.equal(kept?.status, "won");
    assert.equal(kept?.estimate_number, null);

    const query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    async function allocate() {
      await db.query(`select set_config('crok.shop_id', 'shop-won', true), set_config('crok.user_id', 'ada', true)`);
      await db.query(`select job_number_ensure('shop-won')`);
      const row = (await db.query<{
        allocated: number | string;
        prefix: string;
        pad_width: number;
        year_suffix: boolean;
        year_sep: string;
        year_first: boolean;
      }>(ALLOCATE_INCREMENT_SQL, ["shop-won", "job"])).rows[0];
      if (!row) throw new Error("no number");
      const seq = Number(row.allocated);
      return {
        seq,
        number: formatEstimateNumber(
          {
            prefix: row.prefix,
            padWidth: Number(row.pad_width),
            yearSuffix: row.year_suffix,
            yearSep: row.year_sep,
            yearFirst: row.year_first,
          },
          seq,
          2026,
        ),
      };
    }
    const openId = (await db.query<{ id: number }>(`select id from projects where number = 'E-0010-2026'`)).rows[0]!.id;
    const secondId = (await db.query<{ id: number }>(`select id from projects where number = 'E-0011-2026'`)).rows[0]!.id;

    await db.exec("begin");
    const first = await assignWonJobNumberWith(query, allocate, openId, "shop-won");
    await db.exec("commit");
    assert.equal(first.allocated, true);
    assert.equal(first.estimateNumber, "E-0010-2026");
    assert.equal(first.jobNumber, "2026-000001");
    const stored = (await db.query<{ number: string; estimate_number: string; status: string }>(
      `select number, estimate_number, status from projects where id = $1`,
      [openId],
    )).rows[0];
    assert.equal(stored?.number, "2026-000001");
    assert.equal(stored?.estimate_number, "E-0010-2026");
    assert.equal(stored?.status, "estimate");

    await db.exec("begin");
    const retry = await assignWonJobNumberWith(query, allocate, openId, "shop-won");
    await db.exec("commit");
    assert.equal(retry.allocated, false);
    assert.equal(retry.jobNumber, "2026-000001");
    assert.equal(retry.estimateNumber, "E-0010-2026");

    await db.query(`update projects set status = 'estimate' where id = $1`, [openId]);
    await db.exec("begin");
    const unwound = await assignWonJobNumberWith(query, allocate, openId, "shop-won");
    await db.exec("commit");
    assert.equal(unwound.allocated, false);
    assert.equal(unwound.jobNumber, "2026-000001");
    const counter = (await db.query<{ next_seq: number | string }>(
      `select next_seq from estimate_number_formats where shop_id = 'shop-won' and kind = 'job'`,
    )).rows[0];
    assert.equal(Number(counter?.next_seq), 2);

    const claims = await Promise.all([
      db.query(`update projects set estimate_number = number where id = $1 and estimate_number is null returning id`, [secondId]),
      db.query(`update projects set estimate_number = number where id = $1 and estimate_number is null returning id`, [secondId]),
    ]);
    assert.equal(claims.filter((result) => result.rows.length === 1).length, 1);
    await db.query(`update projects set estimate_number = null where id = $1`, [secondId]);

    await db.exec("begin");
    const second = await assignWonJobNumberWith(query, allocate, secondId, "shop-won");
    await db.exec("commit");
    assert.equal(second.allocated, true);
    assert.equal(second.estimateNumber, "E-0011-2026");
    assert.equal(second.jobNumber, "2026-000002");
    const still = (await db.query<{ number: string; estimate_number: string | null }>(
      `select number, estimate_number from projects where name = 'already won'`,
    )).rows[0];
    assert.equal(still?.number, "H-0004-2026");
    assert.equal(still?.estimate_number, null);
    await db.close();
  });
});

describe("settings surface", () => {
  it("puts the live preview on Estimate settings for an owner or admin", () => {
    const page = readFileSync(`${root}src/routes/print-options.tsx`, "utf8");
    const card = readFileSync(`${root}src/components/estimate-number-settings.tsx`, "utf8");
    assert.match(page, /EstimateNumberSettings/);
    assert.match(card, /"po-number"/);
    assert.match(card, /estimate-number-preview/);
    assert.match(card, /job-number-preview/);
    assert.doesNotMatch(card, /number-format-tab-job/);
    assert.doesNotMatch(page, /number-format-tab-job/);
    assert.match(card, /Before the number/);
    assert.match(card, /getJobNumberFormat/);
    assert.match(card, /kind === "job"/);
    assert.match(card, /Save number format/);
    assert.match(card, /canEditEstimateNumbers/);
    assert.equal(card.split("The next estimate uses this format.").length - 1, 1);
    assert.equal(card.split("The next job uses this format.").length - 1, 1);
    assert.match(card, /Job numbers are set under Jobs, Settings\./);
    assert.match(card, /E-, H-, or leave it blank\./);
    assert.match(card, /4 shows 0010\. A longer number is not cut off\./);
    assert.match(card, /It can move forward\. It cannot go back\./);
    assert.match(card, /number-format-fields/);
    assert.match(card, /number-format-input number-format-input-prefix/);
    assert.match(card, /number-format-input-digits/);
    assert.match(card, /number-format-input-sep/);
    assert.match(card, /number-format-input-next/);
    assert.match(card, /number-format-preview/);
    assert.doesNotMatch(card, /sm:grid-cols-2/);
    assert.doesNotMatch(card, /The next \{noun\} uses this format/);
    const css = readFileSync(`${root}src/styles.css`, "utf8");
    assert.match(css, /\.number-format-input-prefix \{[^}]*width:\s*8ch/);
    assert.match(css, /\.number-format-input-digits \{[^}]*width:\s*5ch/);
    assert.match(css, /\.number-format-input-sep \{[^}]*width:\s*4ch/);
    assert.match(css, /\.number-format-input-next \{[^}]*width:\s*10ch/);
    assert.match(css, /field-sizing:\s*content/);
    assert.match(css, /\.number-format-preview \{[^}]*width:\s*fit-content/);
    assert.match(css, /@media \(max-width: 40rem\) \{[\s\S]*\.number-format-fields \{[\s\S]*flex-direction:\s*column/);
    const jobs = readFileSync(`${root}src/components/job-setup.tsx`, "utf8");
    assert.match(jobs, /EstimateNumberSettings kind="job"/);
    assert.match(jobs, /data-testid="job-setup"/);
    assert.doesNotMatch(jobs, /Back to standard/);
  });
});
