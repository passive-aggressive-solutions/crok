/**
 * NEW-A: a person on shop B must not read or change shop A's job files.
 * The guard is what every job-file server function calls. These tests run
 * that guard and then the same SQL the server runs, for each action.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Query } from "./accounting-core.ts";
import {
  JOB_FILE_JOB_NOT_FOUND,
  JOB_FILE_NOT_FOUND,
  JOB_TRASH_NOT_FOUND,
  guardJobFileAccess,
  type JobFileNotFound,
  type JobFileTarget,
} from "./job-file-guard.ts";
import type { ShopScope } from "./job-guard-core.ts";
import * as ops from "./job-explorer-ops.ts";

const SECRET = "S".repeat(96);
const GONE_FILE = "Some of those files are gone. Refresh and try again.";
const GONE_FOLDER = "That folder is gone. Refresh and try again.";

const lex = (): ShopScope => ({ shopId: "lex", users: ["lex-admin", "lex-est"], bypass: false });
const ours = (): ShopScope => ({ shopId: "ours", users: ["pam", "ada", "est"], bypass: false });

let pg: PGlite;
const sql = {
  async query<T>(text: string, params?: unknown[]) {
    return (await pg.query<T>(text, params as unknown[])).rows;
  },
};
const q: Query = (text, params) => sql.query(text, params);

let oursJob: number;
let oursJob2: number;
let legacyJob: number;
let lexJob: number;
let plans: number;
let photos: number;
let lexFolder: number;
let secretFile: number;
let lexFile: number;

async function seed() {
  await pg.exec(`
    drop table if exists field_files, field_folders, field_jobs;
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
      deleted_at timestamptz,
      deleted_by text,
      trash_batch text,
      trash_root boolean not null default false
    );
    create table field_files (
      id serial primary key,
      job_id int not null references field_jobs(id) on delete cascade,
      folder_id int not null references field_folders(id) on delete cascade,
      filename text not null,
      body text not null default '',
      size int not null default 0,
      created_at timestamptz not null default now(),
      content_type text not null default 'text/plain',
      data bytea,
      locked_by text,
      locked_at timestamptz,
      created_by text not null default '',
      shelf_id int,
      deleted_at timestamptz,
      deleted_by text,
      trash_batch text,
      trash_root boolean not null default false
    );
  `);
  oursJob = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number) values ('pam', 'ours', '2026-000028') returning id`,
  ))[0].id;
  oursJob2 = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number) values ('crew', 'ours', '2026-000029') returning id`,
  ))[0].id;
  legacyJob = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number) values ('pam', null, '2026-000030') returning id`,
  ))[0].id;
  lexJob = (await q<{ id: number }>(
    `insert into field_jobs (user_id, shop_id, number) values ('lex-admin', 'lex', '2026-000099') returning id`,
  ))[0].id;
  plans = (await q<{ id: number }>(`insert into field_folders (job_id, name) values ($1, 'Plans') returning id`, [oursJob]))[0].id;
  photos = (await q<{ id: number }>(`insert into field_folders (job_id, name) values ($1, 'Photos') returning id`, [oursJob]))[0].id;
  await q(`insert into field_folders (job_id, name) values ($1, 'Plans')`, [oursJob2]);
  await q(`insert into field_folders (job_id, name) values ($1, 'Plans')`, [legacyJob]);
  lexFolder = (await q<{ id: number }>(`insert into field_folders (job_id, name) values ($1, 'Plans') returning id`, [lexJob]))[0].id;
  secretFile = (await q<{ id: number }>(
    `insert into field_files (job_id, folder_id, filename, body, size, created_by) values ($1, $2, 'secret.txt', $3, $4, 'pam') returning id`,
    [oursJob, plans, SECRET, SECRET.length],
  ))[0].id;
  lexFile = (await q<{ id: number }>(
    `insert into field_files (job_id, folder_id, filename, body, size, created_by) values ($1, $2, 'lex.txt', 'lex', 3, 'lex-admin') returning id`,
    [lexJob, lexFolder],
  ))[0].id;
}

type Snap = { files: unknown[]; folders: unknown[] };

async function snap(): Promise<Snap> {
  const files = await q(
    `select id, job_id, folder_id, filename, body, coalesce(locked_by, '') as locked_by, (deleted_at is null) as live
     from field_files order by id`,
  );
  const folders = await q(
    `select id, job_id, parent_id, name, (deleted_at is null) as live from field_folders order by id`,
  );
  return { files, folders };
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
  assert.doesNotMatch(text, /shop|secret\.txt|TOPSECRET|pwned|E2E pwn/i);
  assert.equal(text.includes(SECRET), false);
}

/** Refuse, and leave every file and folder row as it was. */
async function refused(run: () => Promise<unknown>, expected: string) {
  const before = await snap();
  const text = await message(run());
  assert.equal(text, expected);
  quiet(text);
  assert.deepEqual(await snap(), before);
}

async function guard(scope: ShopScope, target: JobFileTarget, notFound?: JobFileNotFound) {
  await guardJobFileAccess(q, scope, target, notFound);
}

before(async () => {
  pg = new PGlite();
});
after(async () => {
  await pg.close();
});
beforeEach(seed);

describe("another shop is refused on every job file action", () => {
  const attackers = [
    { who: "Lexington admin" },
    { who: "Lexington estimator" },
  ];

  for (const { who } of attackers) {
    const scope = lex;

    it(`${who} cannot read the other shop's file`, async () => {
      await refused(async () => {
        await guard(scope(), { fileIds: [secretFile], includeDeleted: true });
        return q(`select filename, body from field_files where id = $1`, [secretFile]);
      }, JOB_FILE_NOT_FOUND);
    });

    it(`${who} cannot rename, move, copy, or trash the other shop's file`, async () => {
      await refused(
        () => guard(scope(), { fileIds: [secretFile] }, { file: GONE_FILE }).then(() => ops.renameFiles(sql, "lex-admin", { fileIds: [secretFile], name: "pwned.txt" })),
        GONE_FILE,
      );
      await refused(async () => {
        await guard(scope(), { jobId: lexJob }, { job: JOB_FILE_JOB_NOT_FOUND });
        await guard(scope(), { fileIds: [secretFile] }, { file: GONE_FILE });
        await guard(scope(), { folderIds: [lexFolder], belongsToJob: lexJob }, { folder: GONE_FOLDER });
        await ops.pasteFiles(sql, "lex-admin", { fileIds: [secretFile], targetFolderId: lexFolder, mode: "cut", targetJobId: lexJob });
      }, GONE_FILE);
      await refused(async () => {
        await guard(scope(), { jobId: lexJob });
        await guard(scope(), { fileIds: [secretFile] }, { file: GONE_FILE });
        await ops.pasteFiles(sql, "lex-admin", { fileIds: [secretFile], targetFolderId: lexFolder, mode: "copy", targetJobId: lexJob });
      }, GONE_FILE);
      await refused(
        () => guard(scope(), { fileIds: [secretFile] }, { file: GONE_FILE }).then(() => ops.deleteFiles(sql, "lex-admin", { fileIds: [secretFile] })),
        GONE_FILE,
      );
    });

    it(`${who} cannot drop their own file onto the other shop's job`, async () => {
      await refused(async () => {
        await guard(scope(), { jobId: oursJob }, { job: JOB_FILE_JOB_NOT_FOUND });
        await guard(scope(), { fileIds: [lexFile] }, { file: GONE_FILE });
        await guard(scope(), { folderIds: [plans], belongsToJob: oursJob }, { folder: GONE_FOLDER });
        await ops.pasteFiles(sql, "lex-admin", { fileIds: [lexFile], targetFolderId: plans, mode: "copy", targetJobId: oursJob });
      }, JOB_FILE_JOB_NOT_FOUND);
      await refused(async () => {
        await guard(scope(), { jobId: oursJob });
        await guard(scope(), { folderIds: [lexFolder] }, { folder: GONE_FOLDER });
        await ops.pasteFolder(sql, "lex-admin", { folderId: lexFolder, targetJobId: oursJob, targetFolderId: null, mode: "cut" });
      }, JOB_FILE_JOB_NOT_FOUND);
    });

    it(`${who} cannot rename, trash, or create a folder on the other shop's job`, async () => {
      await refused(
        () => guard(scope(), { folderIds: [plans] }, { folder: GONE_FOLDER }).then(() => ops.renameFolder(sql, { folderId: plans, name: "pwned" })),
        GONE_FOLDER,
      );
      await refused(
        () => guard(scope(), { folderIds: [plans] }, { folder: GONE_FOLDER }).then(() => ops.deleteFolder(sql, "lex-admin", { folderId: plans })),
        GONE_FOLDER,
      );
      await refused(async () => {
        await guard(scope(), { jobId: oursJob }, { job: JOB_FILE_JOB_NOT_FOUND, folder: GONE_FOLDER });
        await ops.newFolder(sql, { jobId: oursJob, parentId: null, name: "E2E pwn" });
      }, JOB_FILE_JOB_NOT_FOUND);
      await refused(async () => {
        await guard(scope(), { jobId: oursJob, folderIds: [plans], belongsToJob: oursJob }, { job: JOB_FILE_JOB_NOT_FOUND, folder: "Folder not found" });
        await q(
          `insert into field_files (job_id, folder_id, filename, body, created_by) values ($1, $2, 'upload.txt', 'nope', 'lex-admin')`,
          [oursJob, plans],
        );
      }, JOB_FILE_JOB_NOT_FOUND);
    });

    it(`${who} cannot check out, check in, list, restore, or purge the other shop's files`, async () => {
      await refused(async () => {
        await guard(scope(), { fileIds: [secretFile] });
        await q(`update field_files set locked_by = 'lex-admin' where id = $1`, [secretFile]);
      }, JOB_FILE_NOT_FOUND);
      await refused(async () => {
        await guard(scope(), { fileIds: [secretFile] });
        await q(
          `insert into field_files (job_id, folder_id, filename, body, created_by) values ($1, $2, 'checked-in.txt', 'x', 'lex-admin')`,
          [oursJob, plans],
        );
      }, JOB_FILE_NOT_FOUND);
      await ops.deleteFiles(sql, "pam", { fileIds: [secretFile] });
      const batch = (await q<{ trash_batch: string }>(`select trash_batch from field_files where id = $1`, [secretFile]))[0].trash_batch;
      await refused(() => guard(scope(), { jobId: oursJob }, { job: JOB_FILE_JOB_NOT_FOUND }), JOB_FILE_JOB_NOT_FOUND);
      const listed = await ops.listTrash(sql, { jobId: oursJob, scope: scope() });
      assert.deepEqual(listed, []);
      assert.equal(JSON.stringify(listed).includes("secret.txt"), false);
      const all = await ops.listTrash(sql, { scope: scope() });
      assert.equal(all.some((row) => row.name === "secret.txt"), false);
      await refused(() => guard(scope(), { batch }).then(() => ops.restoreTrash(sql, { batch })), JOB_TRASH_NOT_FOUND);
      await refused(() => guard(scope(), { batch }).then(() => ops.purgeTrash(sql, { batch })), JOB_TRASH_NOT_FOUND);
      const still = await q<{ body: string; live: boolean }>(
        `select body, (deleted_at is not null) as live from field_files where id = $1`,
        [secretFile],
      );
      assert.equal(still[0].body, SECRET);
      assert.equal(still[0].live, true);
    });
  }

  it("the platform developer scope is the only cross-shop bypass", async () => {
    await guard({ shopId: "lex", users: ["lex-admin"], bypass: true }, { fileIds: [secretFile], includeDeleted: true });
    await assert.rejects(guard(lex(), { fileIds: [secretFile] }), (err: Error) => err.message === JOB_FILE_NOT_FOUND);
  });

  it("a missing id and another shop's id answer the same not-found", async () => {
    assert.equal(await message(guard(lex(), { jobId: 999999 })), JOB_FILE_JOB_NOT_FOUND);
    assert.equal(await message(guard(lex(), { jobId: oursJob })), JOB_FILE_JOB_NOT_FOUND);
    assert.equal(await message(guard(lex(), { fileIds: [999999] })), JOB_FILE_NOT_FOUND);
    assert.equal(await message(guard(lex(), { fileIds: [secretFile] })), JOB_FILE_NOT_FOUND);
    assert.equal(await message(guard(lex(), { folderIds: [999999] }, { folder: GONE_FOLDER })), GONE_FOLDER);
    assert.equal(await message(guard(lex(), { folderIds: [plans] }, { folder: GONE_FOLDER })), GONE_FOLDER);
    assert.equal(await message(guard(lex(), { batch: "00000000-0000-4000-8000-000000000000" })), JOB_TRASH_NOT_FOUND);
  });

  it("opening trash does not purge the other shop's expired files", async () => {
    await ops.deleteFiles(sql, "pam", { fileIds: [secretFile] });
    await q(`update field_files set deleted_at = now() - interval '40 days' where id = $1`, [secretFile]);
    assert.equal(await ops.purgeExpired(sql, 30, new Date(), lex()), 0);
    assert.equal((await q(`select 1 from field_files where id = $1`, [secretFile])).length, 1);
    assert.equal(await ops.purgeExpired(sql, 30, new Date(), ours()), 1);
    assert.equal((await q(`select 1 from field_files where id = $1`, [secretFile])).length, 0);
  });

  it("one foreign id in a batch refuses the whole rename", async () => {
    await refused(
      () => guard(ours(), { fileIds: [secretFile, lexFile] }, { file: GONE_FILE }).then(() =>
        ops.renameFiles(sql, "ada", { fileIds: [secretFile, lexFile], name: "pwned.txt" }),
      ),
      GONE_FILE,
    );
  });
});

describe("the same shop can still use its job files", () => {
  it("reads the bytes, including a job opened under another user id", async () => {
    await guard(ours(), { fileIds: [secretFile], includeDeleted: true });
    const row = (await q<{ filename: string; body: string }>(`select filename, body from field_files where id = $1`, [secretFile]))[0];
    assert.equal(row.filename, "secret.txt");
    assert.equal(row.body, SECRET);
    assert.equal(row.body.length, 96);
    await guard(ours(), { jobId: oursJob2 });
    await guard(ours(), { jobId: legacyJob });
  });

  it("renames, uploads, makes a folder, copies, and moves", async () => {
    await guard(ours(), { fileIds: [secretFile] }, { file: GONE_FILE });
    const renamed = await ops.renameFiles(sql, "ada", { fileIds: [secretFile], name: "issued.txt" });
    assert.equal(renamed.name, "issued.txt");

    await guard(ours(), { jobId: oursJob, folderIds: [plans], belongsToJob: oursJob }, { job: "Folder not found", folder: "Folder not found" });
    await q(
      `insert into field_files (job_id, folder_id, filename, body, created_by) values ($1, $2, 'upload.txt', 'ok', 'ada')`,
      [oursJob, plans],
    );
    assert.equal((await q(`select 1 from field_files where filename = 'upload.txt' and job_id = $1`, [oursJob])).length, 1);

    await guard(ours(), { jobId: oursJob }, { job: JOB_FILE_JOB_NOT_FOUND, folder: GONE_FOLDER });
    const made = await ops.newFolder(sql, { jobId: oursJob, parentId: null, name: "Field notes" });
    assert.equal(made.name, "Field notes");

    await guard(ours(), { jobId: oursJob });
    await guard(ours(), { fileIds: [secretFile] }, { file: GONE_FILE });
    await guard(ours(), { folderIds: [photos], belongsToJob: oursJob }, { folder: GONE_FOLDER });
    const copied = await ops.pasteFiles(sql, "ada", { fileIds: [secretFile], targetFolderId: photos, mode: "copy", targetJobId: oursJob });
    assert.equal(copied.count, 1);
    const moved = await ops.pasteFiles(sql, "ada", { fileIds: [secretFile], targetFolderId: photos, mode: "cut", targetJobId: oursJob });
    assert.equal(moved.count, 1);
    const where = (await q<{ folder_id: number }>(`select folder_id from field_files where id = $1`, [secretFile]))[0];
    assert.equal(Number(where.folder_id), photos);
  });

  it("refuses a folder that belongs to a different job on the same shop", async () => {
    const other = (await q<{ id: number }>(`select id from field_folders where job_id = $1`, [oursJob2]))[0].id;
    await refused(async () => {
      await guard(ours(), { jobId: oursJob, folderIds: [other], belongsToJob: oursJob }, { job: JOB_FILE_JOB_NOT_FOUND, folder: "Folder not found" });
      await q(
        `insert into field_files (job_id, folder_id, filename, body, created_by) values ($1, $2, 'nope.txt', 'x', 'ada')`,
        [oursJob, other],
      );
    }, "Folder not found");
  });

  it("trashes, lists, restores, checks out, and checks in", async () => {
    await guard(ours(), { fileIds: [secretFile] }, { file: GONE_FILE });
    await ops.deleteFiles(sql, "ada", { fileIds: [secretFile] });
    const listed = await ops.listTrash(sql, { jobId: oursJob, scope: ours() });
    assert.equal(listed.some((row) => row.name === "secret.txt"), true);
    const batch = listed.find((row) => row.name === "secret.txt")!.batch;
    await guard(ours(), { batch });
    const restored = await ops.restoreTrash(sql, { batch });
    assert.equal(restored.name, "secret.txt");
    assert.equal((await q<{ live: boolean }>(`select (deleted_at is null) as live from field_files where id = $1`, [secretFile]))[0].live, true);

    await guard(ours(), { fileIds: [secretFile] });
    await q(`update field_files set locked_by = 'ada' where id = $1`, [secretFile]);
    assert.equal((await q<{ locked_by: string }>(`select locked_by from field_files where id = $1`, [secretFile]))[0].locked_by, "ada");

    await guard(ours(), { fileIds: [secretFile] });
    await q(
      `insert into field_files (job_id, folder_id, filename, body, created_by) values ($1, $2, 'secret-v2.txt', 'next', 'ada')`,
      [oursJob, plans],
    );
    assert.equal((await q(`select 1 from field_files where filename = 'secret-v2.txt' and job_id = $1`, [oursJob])).length, 1);
  });

  it("a trashed file on this shop still passes the read guard; another shop's does not", async () => {
    await ops.deleteFiles(sql, "pam", { fileIds: [secretFile] });
    await guard(ours(), { fileIds: [secretFile], includeDeleted: true });
    await assert.rejects(guard(ours(), { fileIds: [secretFile] }), (err: Error) => err.message === JOB_FILE_NOT_FOUND);
    const text = await message(guard(lex(), { fileIds: [secretFile], includeDeleted: true }));
    assert.equal(text, JOB_FILE_NOT_FOUND);
    assert.doesNotMatch(text, /trash/i);
  });

  it("copies a folder onto another job of the same shop", async () => {
    await guard(ours(), { jobId: oursJob2 });
    await guard(ours(), { folderIds: [plans] }, { folder: GONE_FOLDER });
    const copied = await ops.pasteFolder(sql, "ada", { folderId: plans, targetJobId: oursJob2, targetFolderId: null, mode: "copy" });
    const row = await q<{ job_id: number }>(`select job_id from field_folders where id = $1`, [copied.id]);
    assert.equal(Number(row[0].job_id), oursJob2);
    const files = await q(`select filename from field_files where folder_id = $1`, [copied.id]);
    assert.equal(files.length, 1);
  });
});

describe("every job file entry point calls the shop guard", () => {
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

  function guarded(file: string, name: string, before: RegExp) {
    const chunk = body(file, name);
    const at = chunk.indexOf("guardCallerJobFiles");
    assert.ok(at >= 0, `${name} calls guardCallerJobFiles`);
    const later = chunk.slice(at).search(before);
    assert.ok(later >= 0, `${name} guards before ${before}`);
  }

  it("explorer read, list, rename, paste, trash, restore, purge, and mkdir", () => {
    guarded("job-explorer.ts", "pasteJobItems", /ops\.pasteFiles|ops\.pasteFolder/);
    guarded("job-explorer.ts", "renameJobFile", /ops\.renameFiles/);
    guarded("job-explorer.ts", "renameJobFolder", /ops\.renameFolder/);
    guarded("job-explorer.ts", "deleteJobItems", /ops\.deleteFiles|ops\.deleteFolder/);
    guarded("job-explorer.ts", "newJobFolder", /ops\.newFolder/);
    guarded("job-explorer.ts", "jobTrash", /ops\.listTrash/);
    guarded("job-explorer.ts", "restoreJobTrash", /ops\.restoreTrash/);
    guarded("job-explorer.ts", "purgeJobTrash", /ops\.purgeTrash/);
    const trash = body("job-explorer.ts", "jobTrash");
    assert.match(trash, /purgeExpired\(sql, days, new Date\(\), scope\)/);
    assert.match(trash, /listTrash\(sql, \{ jobId: data\.jobId, scope \}\)/);
    const rename = body("job-explorer.ts", "renameJobFile");
    assert.ok(rename.indexOf("await editor(") < rename.indexOf("guardCallerJobFiles"));
    const purge = body("job-explorer.ts", "purgeJobTrash");
    assert.ok(purge.indexOf("canPurgeTrash") < purge.indexOf("guardCallerJobFiles"));
    const view = body("job-explorer.ts", "jobTrash");
    assert.ok(view.indexOf("await viewer(") < view.indexOf("guardCallerJobFiles"));
    for (const name of ["pasteJobItems", "renameJobFile", "renameJobFolder", "deleteJobItems", "newJobFolder", "restoreJobTrash"]) {
      const chunk = body("job-explorer.ts", name);
      const role = chunk.indexOf("await editor(");
      const write = chunk.search(/ops\./);
      assert.ok(role >= 0 && write >= 0 && role < write, `${name} checks edit before the write`);
    }
  });

  it("field file read, download, upload, mkdir, checkout, and check-in", () => {
    guarded("field-jobs.ts", "addFieldFolder", /select id, number from field_jobs/);
    guarded("field-jobs.ts", "removeFieldFolder", /trashJobFolder/);
    guarded("field-jobs.ts", "attachShelfFileToJob", /select id, number from field_jobs/);
    guarded("field-jobs.ts", "addFieldFileChunk", /field_upload/);
    guarded("field-jobs.ts", "addJobFilePiece", /fetch\(/);
    guarded("field-jobs.ts", "addFieldFiles", /storeShopFile/);
    guarded("field-jobs.ts", "saveUploadedJobFile", /storeShopFile/);
    guarded("field-jobs.ts", "readFieldFile", /select filename, content_type, data, body/);
    guarded("field-jobs.ts", "checkInFieldFile", /select file\.locked_by/);
    guarded("field-jobs.ts", "checkInFieldFilePiece", /select file\.locked_by/);
    guarded("field-jobs.ts", "moveFieldFile", /select file\.locked_by/);
    guarded("field-jobs.ts", "saveVaultToJob", /vault_files/);
    const read = body("field-jobs.ts", "readFieldFile");
    assert.ok(read.indexOf("canViewJobFiles") < read.indexOf("guardCallerJobFiles"));
    assert.match(read, /includeDeleted: true/);
    for (const name of [
      "addFieldFolder",
      "removeFieldFolder",
      "attachShelfFileToJob",
      "addFieldFileChunk",
      "addJobFilePiece",
      "addFieldFiles",
      "saveUploadedJobFile",
      "checkInFieldFile",
      "checkInFieldFilePiece",
      "moveFieldFile",
      "saveVaultToJob",
    ]) {
      const chunk = body("field-jobs.ts", name);
      const role = chunk.indexOf("requireJobFileEditor(");
      const guardAt = chunk.indexOf("guardCallerJobFiles");
      assert.ok(role >= 0 && guardAt >= 0 && role < guardAt, `${name} checks edit before the shop guard`);
    }
  });

  it("shelf link, shelf store, and office save guard the job before writing", () => {
    guarded("shelf.ts", "linkShelf", /linkShelfFor\(/);
    guarded("shelf.ts", "storeShelf", /storeShopFile/);
    guarded("office-save.ts", "storeOfficeToJob", /fetch\(/);
    const office = body("office-save.ts", "storeOfficeToJob");
    assert.ok(office.indexOf("canEditJobFiles") < office.indexOf("guardCallerJobFiles"));
    assert.ok(office.indexOf("guardCallerJobFiles") < office.indexOf("storeShopFile"));
    const link = body("shelf.ts", "linkShelf");
    assert.ok(link.indexOf("canEditJobFiles") < link.indexOf("guardCallerJobFiles"));
    const store = body("shelf.ts", "storeShelf");
    assert.ok(store.indexOf("canEditJobFiles") < store.indexOf("guardCallerJobFiles"));
  });

  it("the guard query does not select names or bytes", () => {
    const text = src("job-file-guard.ts");
    for (const sqlText of text.match(/`[^`]*`/g) ?? []) {
      assert.doesNotMatch(sqlText, /\b(body|filename|data|content_type)\b/);
    }
  });
});
