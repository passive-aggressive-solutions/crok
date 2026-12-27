import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { insertUploadedJobFile } from "./job-file-upload.ts";
import {
  addIndustryFile,
  starterContentType,
  starterFileName,
  canConfigureSeeds,
  DEFAULT_CODES,
  defaultCodes,
  industryLocked,
  parseCodeLines,
  resetIndustry,
  saveIndustryCodes,
  saveIndustryDocs,
  saveIndustryFolders,
  seedJob,
  seedsFor,
  seedTablesReady,
  type Query,
} from "./industry-seeds-core.ts";

const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,9}$/;

describe("industry seed rules", () => {
  it("default codes are valid job cost codes, unique per industry", () => {
    for (const [ind, codes] of Object.entries(DEFAULT_CODES)) {
      for (const c of codes) assert.match(c.code, CODE_RE, `${ind} ${c.code}`);
      assert.equal(new Set(codes.map((c) => c.code)).size, codes.length, ind);
    }
    assert.equal(defaultCodes("Unknown")[0].code, "01-0000");
  });
  it("parses code lines", () => {
    assert.deepEqual(parseCodeLines("26-0500 Common work\n\n 26-2400   Panels "), [{ code: "26-0500", description: "Common work" }, { code: "26-2400", description: "Panels" }]);
    assert.throws(() => parseCodeLines("bad! code"), /not a cost code/);
    assert.throws(() => parseCodeLines("A1 x\na1 y"), /twice/);
    assert.throws(() => parseCodeLines("tbd Anything"), /built into every job/);
  });
  it("only owner, admin or developer configure", () => {
    assert.equal(canConfigureSeeds({ role: "estimator", isOwner: false, isDeveloper: false }), false);
    assert.equal(canConfigureSeeds({ role: "admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canConfigureSeeds({ role: "owner", isOwner: true, isDeveloper: false }), true);
  });
});

describe("seeding a new job (PGLite)", () => {
  let q: Query;
  let job: number;
  const makeJob = async (industry: string) => {
    const id = (await q<{ id: number }>(`insert into field_jobs (user_id, number, name, industry) values ('doug', '2026-0000' || nextval('fj_n'), 'J', $1) returning id`, [industry]))[0].id;
    for (const name of ["Contract", "Safety", "Panel schedules"]) await q(`insert into field_folders (job_id, name, locked) values ($1, $2, true)`, [id, name]);
    return id;
  };
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create sequence fj_n;
      create table field_jobs (id serial primary key, user_id text not null, number text not null, name text not null, industry text not null default 'General');
      create table field_folders (id serial primary key, job_id int not null references field_jobs(id) on delete cascade, name text not null, locked boolean not null default false, parent_id int, deleted_at timestamptz, deleted_by text, trash_batch text, trash_root boolean not null default false);
      create table field_files (id serial primary key, job_id int not null, folder_id int not null references field_folders(id), filename text not null, body text not null default '', size int not null default 0, content_type text not null default 'text/plain', data bytea, shelf_id int, created_by text not null default '', deleted_at timestamptz, deleted_by text, trash_batch text, trash_root boolean not null default false);
    `);
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    assert.equal(await seedTablesReady(q), false);
    for (const f of readdirSync(dir).filter((n) => /^(0035|0038|0041|0161)_/.test(n)).sort()) {
      const text = readFileSync(join(dir, f), "utf8").replace(/^alter table time_segments.*$/gm, "");
      await db.exec(text);
    }
    await db.exec(readFileSync(join(dir, "0041_job_industry_seeds.sql"), "utf8")); // re-run is a no-op
  });

  it("does nothing where the seed tables are missing", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const bare = new PGlite();
    const bq: Query = async <T>(text: string, params: unknown[] = []) => (await bare.query<T>(text, params)).rows;
    assert.deepEqual(await seedJob(bq, { shopId: "s", fieldJobId: 1, industry: "General", userId: "u" }), { costCodes: 0, documents: 0, skipped: "tables-not-ready" });
  });

  it("seeds default CSI codes and documents, once, and locks the industry", async () => {
    job = await makeJob("Electrical");
    const r = await seedJob(q, { shopId: "doug", fieldJobId: job, industry: "Electrical", userId: "doug" });
    assert.equal(r.costCodes, DEFAULT_CODES.Electrical.length);
    assert.equal(r.documents, 3);
    const codes = await q<{ code: string }>(`select code from job_cost_codes where field_job_id = $1 order by sort_order`, [job]);
    assert.deepEqual(codes.map((c) => c.code), DEFAULT_CODES.Electrical.map((c) => c.code));
    const files = await q<{ name: string; filename: string }>(`select f.name, x.filename from field_files x join field_folders f on f.id = x.folder_id where x.job_id = $1 order by 1, 2`, [job]);
    assert.deepEqual(files.map((f) => `${f.name}/${f.filename}`), ["Panel schedules/panel-schedule-template.txt", "Safety/job-hazard-analysis.txt", "Safety/lockout-tagout.txt"]);
    assert.equal(await industryLocked(q, job), true);
    assert.equal((await seedJob(q, { shopId: "doug", fieldJobId: job, industry: "Electrical", userId: "doug" })).skipped, "already-seeded");
  });

  it("coexists with the built-in TBD code: never duplicates, changes or removes it", async () => {
    const j = await makeJob("General");
    await q(`insert into job_cost_codes (field_job_id, code, description, sort_order, is_default, created_by) values ($1, 'TBD', 'Unassigned – recode before submitting', 1e9, true, 'system')`, [j]);
    await q(`insert into industry_cost_codes (shop_id, industry, code, description) values ('legacy', 'General', 'TBD', 'old list')`);
    await q(`insert into industry_seed_custom (shop_id, industry, kind) values ('legacy', 'General', 'codes')`);
    await assert.rejects(saveIndustryCodes(q, "doug", "General", [{ code: "TBD", description: "x" }]), /built into every job/);
    const r = await seedJob(q, { shopId: "legacy", fieldJobId: j, industry: "General", userId: "doug" });
    assert.equal(r.costCodes, 0);
    const rows = await q<{ code: string; description: string; is_default: boolean }>(`select code, description, is_default from job_cost_codes where field_job_id = $1`, [j]);
    assert.deepEqual(rows, [{ code: "TBD", description: "Unassigned – recode before submitting", is_default: true }]);
  });

  it("uses the shop's own lists per industry, adds missing folders, and resets", async () => {
    await saveIndustryCodes(q, "doug", "General", parseCodeLines("01-0000 GC\n07-5000 Roofing\n07-6000 Flashing"));
    await saveIndustryDocs(q, "doug", "General", [{ folder: "Warranty", filename: "roof-warranty.txt", body: "20-year NDL" }]);
    await assert.rejects(saveIndustryDocs(q, "doug", "General", [{ folder: "A", filename: "x/y", body: "" }]), /slashes/);
    const s = await seedsFor(q, "doug", "General");
    assert.equal(s.customCodes && s.customDocs, true);
    assert.equal((await seedsFor(q, "other", "General")).customCodes, false, "other shops keep defaults");
    const g = await makeJob("General");
    const r = await seedJob(q, { shopId: "doug", fieldJobId: g, industry: "General", userId: "doug" });
    assert.deepEqual(r, { costCodes: 3, documents: 1 });
    const folder = await q<{ locked: boolean }>(`select locked from field_folders where job_id = $1 and name = 'Warranty'`, [g]);
    assert.equal(folder[0].locked, false);
    await saveIndustryDocs(q, "doug", "Concrete", []);
    const c = await makeJob("Concrete");
    assert.equal((await seedJob(q, { shopId: "doug", fieldJobId: c, industry: "Concrete", userId: "doug" })).documents, 0, "an emptied list stays empty");
    await resetIndustry(q, "doug", "General");
    assert.equal((await seedsFor(q, "doug", "General")).codes.length, DEFAULT_CODES.General.length);
  });

  it("copies an uploaded starter file through the job upload row, not inline bytes", async () => {
    await saveIndustryFolders(q, "doug", "Electrical", [
      { name: "Safety", locked: true },
      { name: "Drawings", locked: false, from: "Panel schedules" },
    ]);
    await addIndustryFile(q, "doug", "Electrical", {
      folder: "Drawings",
      filename: "one-line.pdf",
      contentType: "application/pdf",
      size: 8,
      hostId: "seedhost1",
      sha256: "abc",
      volumeId: 4,
    });
    assert.throws(() => starterFileName("a/b.pdf"), /slashes/);
    assert.throws(() => starterContentType("not a type"), /not allowed/);
    const stored = await q<{ host_id: string; body: string }>(
      `select host_id, body from industry_seed_docs where shop_id = 'doug' and filename = 'one-line.pdf'`,
    );
    assert.equal(stored[0]?.host_id, "seedhost1");
    assert.equal(stored[0]?.body, "");
    const seeds = await seedsFor(q, "doug", "Electrical");
    assert.equal(seeds.docs.find((d) => d.filename === "one-line.pdf")?.hostId, "seedhost1");
    const j = await makeJob("Electrical");
    const r = await seedJob(q, {
      shopId: "doug",
      fieldJobId: j,
      industry: "Electrical",
      userId: "doug",
      placeHostFile: async (file) => {
        await insertUploadedJobFile(q, {
          jobId: j,
          folderId: file.folderId,
          filename: file.filename,
          size: file.size,
          contentType: file.contentType,
          userId: "doug",
          shelfId: 9,
        });
      },
    });
    assert.ok(r.documents >= 1);
    const file = await q<{ body: string; data: Uint8Array | null; shelf_id: number; content_type: string }>(
      `select body, data, shelf_id, content_type from field_files where job_id = $1 and filename = 'one-line.pdf'`,
      [j],
    );
    assert.equal(file[0]?.body, "");
    assert.equal(file[0]?.data, null);
    assert.equal(Number(file[0]?.shelf_id), 9);
    assert.equal(file[0]?.content_type, "application/pdf");
  });
});

describe("server functions", () => {
  it("every industry seed server function is signed in and shop-scoped; writes need owner/admin", () => {
    const src = readFileSync(join(import.meta.dirname, "industry-seeds.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.equal(fns.length, 7);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, fn.startsWith("get") ? /await seedReader\(context\.userId\)/ : /await seedEditor\(context\.userId\)/, `${fn} rights`);
    }
    const ed = src.slice(src.indexOf("async function seedEditor"), src.indexOf("function friendly"));
    assert.match(ed, /canConfigureSeeds\(me\)/);
    const fj = readFileSync(join(import.meta.dirname, "field-jobs.ts"), "utf8");
    assert.match(fj, /await plantFolders\([^)]*\);\n\s*await seedNewJob\(/, "openFieldJob seeds after the folders");
    assert.match(src, /seedEditor\(context\.userId\)/);
    assert.match(src, /starterFileName/);
    assert.match(src, /starterContentType/);
    assert.match(src, /storeIndustrySeedOnVolume/);
    assert.doesNotMatch(src, /industry_seed_docs[\s\S]{0,200}data bytea|content_type, data/);
    assert.match(fj, /saveUploadedJobFile/);
    assert.match(fj, /getModuleFile/);
  });
});
