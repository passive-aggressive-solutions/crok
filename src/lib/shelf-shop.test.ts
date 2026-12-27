/**
 * Cross-tenant shelf files. Another shop's admin must not list, issue, obsolete,
 * link, copy-on-open, or read our drawing. A missing id and their id answer the
 * same not-found string.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Query } from "./accounting-core.ts";
import { VIEW_ONLY_MESSAGE } from "./job-explorer-core.ts";
import type { ShopScope } from "./job-guard-core.ts";
import {
  SHELF_JOB_NOT_FOUND,
  SHELF_NOT_FOUND,
  SHELF_VIEW_DENIED,
  claimShelfOnJob,
  copyLooseShelfFiles,
  issueShelfFor,
  linkShelfFor,
  listShelfRows,
  obsoleteShelfFor,
  readShelfFor,
} from "./shelf-shop.ts";

const SECRET = "TOPSECRET-DRAWING-BYTES";
const OURS_NAME = "one-line.pdf";
const LEX_NAME = "lex-panel.pdf";

const lex = (): ShopScope => ({ shopId: "lex", users: ["lex-admin"], bypass: false });
const ours = (): ShopScope => ({ shopId: "ours", users: ["pam", "ada"], bypass: false });
const editor = { canView: true, canEdit: true };
const viewer = { canView: true, canEdit: false };
const blind = { canView: false, canEdit: false };

let pg: PGlite;
const sql = {
  async query<T>(text: string, params?: unknown[]) {
    return (await pg.query<T>(text, params as unknown[])).rows;
  },
};
const q: Query = (text, params) => sql.query(text, params);

let oursJob: number;
let lexJob: number;
let oursDraft: number;
let oursIssued: number;
let lexDraft: number;
let lexIssued: number;

async function seed() {
  await pg.exec(`
    drop table if exists field_files, field_folders, field_jobs, shop_files;
    create table field_jobs (
      id serial primary key,
      user_id text not null,
      shop_id text,
      number text not null
    );
    create table field_folders (
      id serial primary key,
      job_id int not null references field_jobs(id) on delete cascade,
      name text not null,
      locked boolean not null default false,
      parent_id int,
      deleted_at timestamptz
    );
    create table field_files (
      id serial primary key,
      job_id int not null references field_jobs(id) on delete cascade,
      folder_id int not null references field_folders(id) on delete cascade,
      filename text not null,
      body text not null default '',
      size int not null default 0,
      content_type text not null default 'application/pdf',
      data bytea,
      created_by text not null default '',
      shelf_id int,
      deleted_at timestamptz
    );
    create table shop_files (
      id serial primary key,
      user_id text not null,
      shop_id text,
      filename text not null,
      content_type text not null default 'application/pdf',
      size int not null default 0,
      data bytea,
      doc_class text not null default 'Record',
      rev int not null default 1,
      status text not null default 'draft',
      pocket_id int,
      project_id int,
      field_job_id int,
      supersedes_id int,
      created_by text not null default '',
      created_at timestamptz not null default now(),
      locked_by text,
      issued_by text,
      issued_at timestamptz
    );
  `);
  oursJob = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number) values ('pam', 'ours', '2026-000028') returning id`,
  ))[0].id;
  lexJob = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number) values ('lex-admin', 'lex', '2026-000099') returning id`,
  ))[0].id;
  const bytes = Buffer.from(SECRET);
  oursDraft = (await q<{ id: number }>(
    `insert into shop_files (user_id, shop_id, filename, size, data, doc_class, status, created_by)
     values ('pam', 'ours', $1, $2, $3, 'Drawing', 'draft', 'pam') returning id`,
    [OURS_NAME, bytes.length, bytes],
  ))[0].id;
  oursIssued = (await q<{ id: number }>(
    `insert into shop_files (user_id, shop_id, filename, size, data, doc_class, status, rev, created_by)
     values ('pam', 'ours', 'panel-r1.pdf', 4, $1, 'Drawing', 'issued', 1, 'pam') returning id`,
    [Buffer.from("ours-issued")],
  ))[0].id;
  lexDraft = (await q<{ id: number }>(
    `insert into shop_files (user_id, shop_id, filename, size, data, doc_class, status, created_by)
     values ('lex-admin', 'lex', $1, 3, $2, 'Drawing', 'draft', 'lex-admin') returning id`,
    [LEX_NAME, Buffer.from("lex")],
  ))[0].id;
  lexIssued = (await q<{ id: number }>(
    `insert into shop_files (user_id, shop_id, filename, size, data, doc_class, status, rev, created_by)
     values ('lex-admin', 'lex', 'lex-issued.pdf', 3, $1, 'Drawing', 'issued', 2, 'lex-admin') returning id`,
    [Buffer.from("lex-issued")],
  ))[0].id;
}

type ShelfSnap = { id: number; status: string; field_job_id: number | null; filename: string; issued_by: string | null };

async function shelfSnap(): Promise<ShelfSnap[]> {
  return q<ShelfSnap>(
    `select id, status, field_job_id, filename, issued_by from shop_files order by id`,
  );
}

function rowOf(rows: ShelfSnap[], id: number): ShelfSnap {
  const row = rows.find((item) => Number(item.id) === id);
  assert.ok(row, `shelf ${id}`);
  return row;
}

function statusOf(rows: ShelfSnap[], id: number): string {
  return rowOf(rows, id).status;
}

async function fileCount(): Promise<number> {
  const rows = await q<{ n: number }>(`select count(*)::int as n from field_files`);
  return Number(rows[0].n);
}

async function message(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  assert.fail("expected a refusal");
}

function quiet(text: string) {
  assert.equal(text.includes(SECRET), false);
  assert.equal(text.includes(OURS_NAME), false);
  assert.equal(text.includes(LEX_NAME), false);
  assert.doesNotMatch(text, /shop|lex|ours|pam/i);
}

async function refused(run: () => Promise<unknown>, expected: string) {
  const beforeShelf = await shelfSnap();
  const beforeFiles = await fileCount();
  const text = await message(run());
  assert.equal(text, expected);
  quiet(text);
  assert.deepEqual(await shelfSnap(), beforeShelf);
  assert.equal(await fileCount(), beforeFiles);
}

before(async () => {
  pg = new PGlite();
});
after(async () => {
  await pg.close();
});
beforeEach(seed);

describe("another shop cannot see or change shelf files", () => {
  it("list returns this shop only", async () => {
    const theirs = await listShelfRows(q, lex(), editor);
    assert.deepEqual(theirs.map((row) => row.filename).sort(), [LEX_NAME, "lex-issued.pdf"].sort());
    assert.equal(JSON.stringify(theirs).includes(OURS_NAME), false);
    assert.equal(JSON.stringify(theirs).includes(SECRET), false);
    const mine = await listShelfRows(q, ours(), editor);
    assert.equal(mine.some((row) => row.filename === OURS_NAME), true);
    assert.equal(mine.some((row) => row.filename === LEX_NAME), false);
    await refused(() => listShelfRows(q, ours(), blind), SHELF_VIEW_DENIED);
  });

  it("issue and obsolete refuse another shop and a view-only role", async () => {
    const missing = await message(issueShelfFor(q, lex(), editor, "lex-admin", 999999));
    const foreign = await message(issueShelfFor(q, lex(), editor, "lex-admin", oursDraft));
    assert.equal(missing, SHELF_NOT_FOUND);
    assert.equal(foreign, missing);
    quiet(foreign);
    await refused(() => issueShelfFor(q, lex(), editor, "lex-admin", oursDraft), SHELF_NOT_FOUND);
    await refused(() => issueShelfFor(q, lex(), editor, "lex-admin", oursIssued), SHELF_NOT_FOUND);
    await refused(() => issueShelfFor(q, ours(), viewer, "ada", oursDraft), VIEW_ONLY_MESSAGE);

    const issued = await issueShelfFor(q, ours(), editor, "pam", oursDraft);
    assert.equal(issued.filename, OURS_NAME);
    assert.equal(statusOf(await shelfSnap(), oursDraft), "issued");

    await q(`update shop_files set supersedes_id = $2 where id = $1`, [oursDraft, lexIssued]);
    await q(`update shop_files set status = 'draft', issued_by = null where id = $1`, [oursDraft]);
    await issueShelfFor(q, ours(), editor, "pam", oursDraft);
    const afterIssue = await shelfSnap();
    assert.equal(statusOf(afterIssue, lexIssued), "issued");
    assert.equal(statusOf(afterIssue, oursDraft), "issued");

    const missingObs = await message(obsoleteShelfFor(q, lex(), editor, 999999));
    const foreignObs = await message(obsoleteShelfFor(q, lex(), editor, oursDraft));
    assert.equal(missingObs, SHELF_NOT_FOUND);
    assert.equal(foreignObs, missingObs);
    await refused(() => obsoleteShelfFor(q, lex(), editor, oursDraft), SHELF_NOT_FOUND);
    await refused(() => obsoleteShelfFor(q, ours(), viewer, oursDraft), VIEW_ONLY_MESSAGE);
    const marked = await obsoleteShelfFor(q, ours(), editor, oursDraft);
    assert.equal(marked.rev, 1);
    const afterObs = await shelfSnap();
    assert.equal(statusOf(afterObs, oursDraft), "obsolete");
    assert.equal(statusOf(afterObs, lexIssued), "issued");
  });

  it("link checks the shelf file and the target job", async () => {
    const missing = await message(linkShelfFor(q, ours(), editor, 999999, oursJob));
    const foreignFile = await message(linkShelfFor(q, ours(), editor, lexDraft, oursJob));
    assert.equal(missing, SHELF_NOT_FOUND);
    assert.equal(foreignFile, missing);
    quiet(foreignFile);
    await refused(() => linkShelfFor(q, lex(), editor, oursDraft, lexJob), SHELF_NOT_FOUND);
    await refused(() => linkShelfFor(q, lex(), editor, lexDraft, oursJob), SHELF_JOB_NOT_FOUND);
    await refused(() => linkShelfFor(q, ours(), viewer, oursDraft, oursJob), VIEW_ONLY_MESSAGE);
    await refused(() => claimShelfOnJob(q, lex(), oursDraft, "pwned.pdf", lexJob), SHELF_NOT_FOUND);
    assert.equal(rowOf(await shelfSnap(), oursDraft).filename, OURS_NAME);

    const linked = await linkShelfFor(q, ours(), editor, oursDraft, oursJob);
    assert.equal(linked.number, "2026-000028");
    const afterLink = await shelfSnap();
    assert.equal(Number(rowOf(afterLink, oursDraft).field_job_id), oursJob);
    assert.equal(rowOf(afterLink, lexDraft).field_job_id, null);
  });

  it("opening a job does not copy another shop's shelf file", async () => {
    await q(`update shop_files set field_job_id = $2 where id = $1`, [oursDraft, lexJob]);
    assert.equal(await copyLooseShelfFiles(q, lex(), "lex-admin", lexJob), 0);
    assert.equal(await fileCount(), 0);
    assert.equal(Number(rowOf(await shelfSnap(), oursDraft).field_job_id), lexJob);

    await q(`update shop_files set field_job_id = $2 where id = $1`, [oursDraft, oursJob]);
    assert.equal(await copyLooseShelfFiles(q, ours(), "pam", oursJob), 1);
    const copied = await q<{ filename: string; shelf_id: number; data: Uint8Array | null; job_id: number }>(
      `select filename, shelf_id, data, job_id from field_files`,
    );
    assert.equal(copied.length, 1);
    assert.equal(copied[0].filename, OURS_NAME);
    assert.equal(Number(copied[0].shelf_id), oursDraft);
    assert.equal(Number(copied[0].job_id), oursJob);
    assert.equal(copied[0].data, null);
    assert.equal(await copyLooseShelfFiles(q, lex(), "lex-admin", oursJob), 0);
    assert.equal(await fileCount(), 1);
  });

  it("read refuses another shop, including a field file that points at their shelf id", async () => {
    const missing = await message(readShelfFor(q, lex(), editor, 999999));
    const foreign = await message(readShelfFor(q, lex(), editor, oursDraft));
    assert.equal(missing, SHELF_NOT_FOUND);
    assert.equal(foreign, missing);
    quiet(foreign);
    await refused(() => readShelfFor(q, lex(), editor, oursDraft), SHELF_NOT_FOUND);
    await refused(() => readShelfFor(q, ours(), blind, oursDraft), SHELF_VIEW_DENIED);

    const folder = (await q<{ id: number }>(
      `insert into field_folders (job_id, name, locked) values ($1, 'Correspondence', true) returning id`,
      [lexJob],
    ))[0].id;
    await q(
      `insert into field_files (job_id, folder_id, filename, size, created_by, shelf_id)
       values ($1, $2, $3, $4, 'pam', $5)`,
      [lexJob, folder, OURS_NAME, SECRET.length, oursDraft],
    );
    await refused(() => readShelfFor(q, lex(), editor, oursDraft), SHELF_NOT_FOUND);

    const got = await readShelfFor(q, ours(), viewer, oursDraft);
    assert.equal(got.filename, OURS_NAME);
    assert.equal(got.bytes.toString(), SECRET);

    const both = await listShelfRows(q, { shopId: "lex", users: ["lex-admin"], bypass: true }, editor);
    assert.equal(both.some((row) => row.filename === OURS_NAME), true);
    const viaBypass = await readShelfFor(q, { shopId: "lex", users: ["lex-admin"], bypass: true }, editor, oursDraft);
    assert.equal(viaBypass.bytes.toString(), SECRET);
  });
});

describe("shelf server functions keep the shop guard in front of the write", () => {
  const src = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");
  function body(file: string, name: string): string {
    const text = src(file);
    const start = text.indexOf(`export const ${name} `) >= 0
      ? text.indexOf(`export const ${name} `)
      : text.indexOf(`export async function ${name}`);
    assert.ok(start >= 0, `${file} ${name}`);
    const next = text.indexOf("\nexport ", start + 10);
    return text.slice(start, next < 0 ? undefined : next);
  }

  it("list, issue, obsolete, and link check the role, then the shop", () => {
    const list = body("shelf.ts", "listShelf");
    assert.ok(list.indexOf("canViewJobFiles") < list.indexOf("listShelfRows"));
    const issue = body("shelf.ts", "issueShelf");
    assert.ok(issue.indexOf("canEditJobFiles") < issue.indexOf("issueShelfFor"));
    const obsolete = body("shelf.ts", "obsoleteShelf");
    assert.ok(obsolete.indexOf("canEditJobFiles") < obsolete.indexOf("obsoleteShelfFor"));
    const link = body("shelf.ts", "linkShelf");
    assert.ok(link.indexOf("canEditJobFiles") < link.indexOf("guardCallerJobFiles"));
    assert.ok(link.indexOf("guardCallerJobFiles") < link.indexOf("linkShelfFor"));
    assert.match(src("shelf.ts"), /shop_id/);
    const guard = body("shelf-shop.ts", "guardShelfFiles");
    assert.doesNotMatch(guard, /\b(filename|data|content_type)\b/);
    const issueFor = body("shelf-shop.ts", "issueShelfFor");
    assert.ok(issueFor.indexOf("VIEW_ONLY_MESSAGE") < issueFor.indexOf("guardShelfFiles"));
    assert.ok(issueFor.indexOf("guardShelfFiles") < issueFor.indexOf("select filename"));
    const linkFor = body("shelf-shop.ts", "linkShelfFor");
    assert.ok(linkFor.indexOf("fieldJobOnShop") < linkFor.indexOf("guardShelfFiles"));
    const copy = body("shelf-shop.ts", "copyLooseShelfFiles");
    assert.match(copy, /s\.shop_id = \$3/);
  });

  it("job open and job-file read use the caller's shop, not the file owner", () => {
    const jobs = src("field-jobs.ts");
    assert.match(jobs, /copyLooseShelfFiles\(/);
    const read = body("field-jobs.ts", "readFieldFile");
    assert.match(read, /readShopFile\(scope,/);
    assert.doesNotMatch(read, /readShopFile\(\s*row\[0\]\.created_by/);
    const attach = body("field-jobs.ts", "attachShelfFileToJob");
    assert.ok(attach.indexOf("guardCallerJobFiles") < attach.indexOf("claimShelfOnJob"));
    assert.match(src("jobs.ts"), /readOwnedShelf\(/);
  });
});
