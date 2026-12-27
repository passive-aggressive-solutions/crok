import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  JobFilesError,
  canEditJobFiles,
  canViewJobFiles,
  checkDeleteFolder,
  checkFolderPaste,
  deleteSummary,
  cleanName,
  uniqueName,
} from "./job-explorer-core.ts";
import * as ops from "./job-explorer-ops.ts";

let pg: PGlite;
const sql = {
  async query<T>(text: string, params?: unknown[]) {
    return (await pg.query<T>(text, params as unknown[])).rows;
  },
};
const ME = "user-me";

async function seed() {
  await pg.exec(`
    drop table if exists field_files, field_folders, field_jobs, shop_files;
    create table field_jobs (id serial primary key, number text not null);
    create table field_folders (id serial primary key, job_id int not null references field_jobs(id) on delete cascade,
      name text not null, locked boolean not null default false, parent_id int, deleted_at timestamptz, deleted_by text, trash_batch text, trash_root boolean not null default false);
    create table field_files (id serial primary key, job_id int not null references field_jobs(id) on delete cascade,
      folder_id int not null references field_folders(id) on delete cascade, filename text not null, body text not null default '',
      size int not null default 0, created_at timestamptz not null default now(), content_type text not null default 'text/plain',
      data bytea, locked_by text, locked_at timestamptz, created_by text not null default '', shelf_id int, deleted_at timestamptz, deleted_by text, trash_batch text, trash_root boolean not null default false);
    create table shop_files (id serial primary key, field_job_id int, shop_id text, data bytea);
    insert into field_jobs (number) values ('2026-000001'), ('2026-000002');
    insert into field_folders (job_id, name, locked, parent_id) values
      (1, 'Contract', true, null),     -- 1
      (1, 'RFIs', false, null),        -- 2
      (1, 'Open', false, 2),           -- 3 (sub of RFIs)
      (2, 'Contract', true, null),     -- 4
      (2, 'Photos', true, null);       -- 5
    insert into shop_files (field_job_id, data) values (1, '\\x00ff');
    insert into field_files (job_id, folder_id, filename, size, shelf_id, created_by) values
      (1, 1, 'contract.pdf', 2, 1, 'owner'),   -- 1 stored blob
      (1, 1, 'notes.txt', 3, null, 'owner'),   -- 2
      (1, 1, 'notes.txt', 4, null, 'owner'),   -- 3 (newer version)
      (1, 3, 'rfi-01.txt', 5, null, 'owner');  -- 4
  `);
}

const files = async () =>
  sql.query<{ id: number; job_id: number; folder_id: number; filename: string; shelf_id: number | null }>(
    `select id, job_id, folder_id, filename, shelf_id from field_files order by id`,
  );
const shelfJob = async () => (await sql.query<{ field_job_id: number | null }>(`select field_job_id from shop_files where id = 1`))[0].field_job_id;
const rejects = (p: Promise<unknown>, re: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof JobFilesError && re.test((e as Error).message));

before(async () => {
  pg = new PGlite();
});
after(async () => {
  await pg.close();
});
beforeEach(seed);

describe("job files permissions", () => {
  const who = (job: string, extra: Partial<{ isOwner: boolean; isDeveloper: boolean }> = {}) => ({
    access: { job },
    isOwner: false,
    isDeveloper: false,
    ...extra,
  });
  it("edit and admin can change; view can only look; none sees nothing", () => {
    assert.equal(canEditJobFiles(who("edit")), true);
    assert.equal(canEditJobFiles(who("admin")), true);
    assert.equal(canEditJobFiles(who("view")), false);
    assert.equal(canViewJobFiles(who("view")), true);
    assert.equal(canEditJobFiles(who("none")), false);
    assert.equal(canViewJobFiles(who("none")), false);
    assert.equal(canViewJobFiles({ access: {}, isOwner: false, isDeveloper: false }), false);
  });
  it("owner and developer always can", () => {
    assert.equal(canEditJobFiles(who("none", { isOwner: true })), true);
    assert.equal(canEditJobFiles(who("none", { isDeveloper: true })), true);
  });
  it("every explorer server function runs authMiddleware and the role check", () => {
    const src = readFileSync(join(import.meta.dirname, "job-explorer.ts"), "utf8");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    assert.ok(fns.length >= 6);
    for (const fn of fns) {
      const start = src.indexOf(`export const ${fn} = createServerFn`);
      const next = src.indexOf("export const ", start + 10);
      const body = src.slice(start, next < 0 ? undefined : next);
      assert.match(body, /\.middleware\(\[authMiddleware\]\)/, `${fn} needs authMiddleware`);
      assert.match(body, /await (editor|viewer|shopAccessFor)\(context\.userId\)/, `${fn} needs the role check`);
    }
  });
});

describe("names", () => {
  it("strips slashes and refuses empty names", () => {
    assert.equal(cleanName(" a/b\\c.txt "), "abc.txt");
    assert.throws(() => cleanName("  "), JobFilesError);
    assert.throws(() => cleanName(".."), JobFilesError);
  });
  it("picks Windows-style names on collision", () => {
    assert.equal(uniqueName("a.txt", ["b.txt"], "copy"), "a.txt");
    assert.equal(uniqueName("a.txt", ["A.TXT"], "copy"), "a - Copy.txt");
    assert.equal(uniqueName("a.txt", ["a.txt", "a - Copy.txt"], "copy"), "a - Copy (2).txt");
    assert.equal(uniqueName("a.txt", ["a.txt"], "move"), "a (2).txt");
  });
  it("folder paste rules", () => {
    const f = (id: number, jobId: number, parentId: number | null, locked = false) => ({ id, jobId, parentId, locked, name: `F${id}` });
    assert.match(checkFolderPaste(f(1, 1, null, true), false, null, 2, "cut")!, /fixed/);
    assert.equal(checkFolderPaste(f(1, 1, null, true), false, null, 2, "copy"), null);
    assert.match(checkFolderPaste(f(2, 1, null), false, f(3, 1, 2), 1, "copy")!, /Subfolders hold files/);
    assert.match(checkFolderPaste(f(2, 1, null), true, f(1, 1, null), 1, "copy")!, /top of a job/);
    assert.match(checkFolderPaste(f(2, 1, null), false, f(2, 1, null), 1, "copy")!, /inside itself/);
    assert.match(checkFolderPaste(f(2, 1, null), false, null, 1, "cut")!, /already there/);
    assert.match(checkFolderPaste(f(2, 1, null), false, f(5, 2, null), 1, "copy")!, /not on this job/);
  });
});

describe("move, copy, rename, delete", () => {
  it("cut moves the whole version stack to another folder", async () => {
    const r = await ops.pasteFiles(sql, ME, { fileIds: [2, 3], targetFolderId: 2, mode: "cut" });
    assert.equal(r.count, 1);
    const rows = await files();
    assert.deepEqual(rows.filter((f) => f.filename === "notes.txt").map((f) => f.folder_id), [2, 2]);
  });

  it("copy across jobs references the same stored blob, no new bytes", async () => {
    await ops.pasteFiles(sql, ME, { fileIds: [1], targetFolderId: 5, mode: "copy", targetJobId: 2 });
    const rows = await files();
    const copy = rows.find((f) => f.job_id === 2)!;
    assert.equal(copy.filename, "contract.pdf");
    assert.equal(copy.shelf_id, 1);
    assert.equal((await sql.query(`select * from shop_files`)).length, 1);
    assert.equal(await shelfJob(), 1, "the original job still holds it");
  });

  it("copy into the same folder names it '- Copy'", async () => {
    await ops.pasteFiles(sql, ME, { fileIds: [2, 3], targetFolderId: 1, mode: "copy" });
    const names = (await files()).filter((f) => f.folder_id === 1).map((f) => f.filename);
    assert.equal(names.filter((n) => n === "notes - Copy.txt").length, 2);
  });

  it("cut across jobs re-points the blob so it does not reappear on the old job", async () => {
    await ops.pasteFiles(sql, ME, { fileIds: [1], targetFolderId: 5, mode: "cut" });
    const moved = (await files()).find((f) => f.id === 1)!;
    assert.equal(moved.job_id, 2);
    assert.equal(await shelfJob(), 2);
  });

  it("cut across jobs does not retarget another shop's shelf file", async () => {
    await sql.query(`update shop_files set shop_id = 'lex' where id = 1`);
    await ops.pasteFiles(sql, ME, {
      fileIds: [1],
      targetFolderId: 5,
      mode: "cut",
      targetJobId: 2,
      scope: { shopId: "ours", users: ["owner"], bypass: false },
    });
    assert.equal((await files()).find((f) => f.id === 1)!.job_id, 2);
    assert.equal(await shelfJob(), 1);
  });

  it("cut across jobs re-points a shelf file on this shop", async () => {
    await sql.query(`update shop_files set shop_id = 'ours' where id = 1`);
    await ops.pasteFiles(sql, ME, {
      fileIds: [1],
      targetFolderId: 5,
      mode: "cut",
      targetJobId: 2,
      scope: { shopId: "ours", users: ["owner"], bypass: false },
    });
    assert.equal(await shelfJob(), 2);
  });

  it("paste checks the target job", async () => {
    await rejects(ops.pasteFiles(sql, ME, { fileIds: [1], targetFolderId: 5, mode: "copy", targetJobId: 1 }), /not on this job/);
  });

  it("a file checked out by someone else cannot be cut, renamed or deleted", async () => {
    await sql.query(`update field_files set locked_by = 'someone' where id = 2`);
    await rejects(ops.pasteFiles(sql, ME, { fileIds: [2], targetFolderId: 2, mode: "cut" }), /checked out/);
    await rejects(ops.renameFiles(sql, ME, { fileIds: [2, 3], name: "x.txt" }), /checked out/);
    await rejects(ops.deleteFiles(sql, ME, { fileIds: [2] }), /checked out/);
    await ops.pasteFiles(sql, ME, { fileIds: [2], targetFolderId: 2, mode: "copy" });
  });

  it("rename moves every version and refuses a duplicate", async () => {
    await ops.renameFiles(sql, ME, { fileIds: [2, 3], name: "minutes.txt" });
    assert.deepEqual((await files()).filter((f) => f.filename === "minutes.txt").map((f) => f.id), [2, 3]);
    await rejects(ops.renameFiles(sql, ME, { fileIds: [1], name: "MINUTES.txt" }), /already in this folder/);
  });

  it("delete files goes to Trash; purge releases the blob", async () => {
    await ops.deleteFiles(sql, ME, { fileIds: [1] });
    await rejects(ops.renameFiles(sql, ME, { fileIds: [1], name: "x.pdf" }), /gone/);
    assert.equal(await shelfJob(), 1);
    const [t] = await ops.listTrash(sql, { jobId: 1 });
    assert.equal(t.name, "contract.pdf");
    await ops.purgeTrash(sql, { batch: t.batch });
    assert.equal((await files()).some((f) => f.id === 1), false);
    assert.equal(await shelfJob(), null);
  });

  it("fixed folders cannot be renamed, deleted or moved", async () => {
    await rejects(ops.renameFolder(sql, { folderId: 1, name: "X" }), /fixed/);
    await rejects(ops.deleteFolder(sql, ME, { folderId: 1 }), /fixed/);
    await rejects(ops.pasteFolder(sql, ME, { folderId: 1, targetJobId: 2, targetFolderId: null, mode: "cut" }), /fixed/);
  });

  it("a folder holding a fixed subfolder cannot be deleted", async () => {
    await sql.query(`update field_folders set locked = true where id = 3`);
    await rejects(ops.deleteFolder(sql, ME, { folderId: 2 }), /holds the fixed folder Open/);
    const left = await sql.query<{ id: number }>(`select id from field_folders where id in (2, 3)`);
    assert.equal(left.length, 2);
  });

  it("delete rules and confirm text", () => {
    const f = { id: 9, jobId: 1, parentId: null, locked: false, name: "Mine" };
    assert.equal(checkDeleteFolder(f), null);
    assert.match(checkDeleteFolder({ ...f, locked: true }) ?? "", /fixed folder/);
    assert.match(checkDeleteFolder(f, [{ name: "Seed", locked: true }]) ?? "", /holds the fixed folder Seed/);
    assert.equal(deleteSummary({ folders: 1, subfolders: 2, files: 1 }), "This also moves 1 file and 2 subfolders inside to Trash.");
    assert.equal(deleteSummary({ folders: 1, subfolders: 0, files: 0 }), "The folder is empty.");
    assert.equal(deleteSummary({ folders: 0, subfolders: 0, files: 3 }), "");
  });

  it("view-only roles cannot delete", () => {
    assert.equal(canEditJobFiles({ access: { job: "view" }, isOwner: false, isDeveloper: false }), false);
    assert.equal(canEditJobFiles({ access: { job: "edit" }, isOwner: false, isDeveloper: false }), true);
  });

  it("added folders rename, and delete takes subfolders and files", async () => {
    await ops.renameFolder(sql, { folderId: 2, name: "RFI log" });
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    const left = await sql.query<{ id: number }>(`select id from field_folders where id in (2, 3) and deleted_at is null`);
    assert.equal(left.length, 0);
    const trashed = await sql.query<{ id: number }>(`select id from field_files where id = 4 and deleted_at is not null`);
    assert.equal(trashed.length, 1);
  });

  it("folder rename trims, refuses slashes, blanks and duplicate siblings, and keeps its files", async () => {
    await rejects(ops.renameFolder(sql, { folderId: 2, name: "a/b" }), /\//);
    await rejects(ops.renameFolder(sql, { folderId: 2, name: "a\\b" }), /\//);
    await rejects(ops.renameFolder(sql, { folderId: 2, name: "   " }), /Give it a name/);
    const sib = (await sql.query<{ name: string }>(`select name from field_folders where id = 1`))[0].name;
    await rejects(ops.renameFolder(sql, { folderId: 2, name: sib.toUpperCase() }), /already here/);
    const before = await sql.query<{ id: number }>(`select id from field_files where folder_id in (2, 3) order by id`);
    const r = await ops.renameFolder(sql, { folderId: 2, name: "  Field   RFIs  " });
    assert.equal(r.name, "Field RFIs");
    const after = await sql.query<{ id: number }>(`select id from field_files where folder_id in (2, 3) order by id`);
    assert.deepEqual(after, before);
    const sub = await sql.query<{ parent_id: number }>(`select parent_id from field_folders where id = 3`);
    assert.equal(Number(sub[0].parent_id), 2);
  });

  it("copy a folder with its subfolder to another job", async () => {
    const r = await ops.pasteFolder(sql, ME, { folderId: 2, targetJobId: 2, targetFolderId: null, mode: "copy" });
    const sub = await sql.query<{ id: number; job_id: number }>(`select id, job_id from field_folders where parent_id = $1`, [r.id]);
    assert.equal(sub.length, 1);
    assert.equal(sub[0].job_id, 2);
    const copied = await sql.query<{ filename: string }>(`select filename from field_files where folder_id = $1`, [sub[0].id]);
    assert.deepEqual(copied.map((c) => c.filename), ["rfi-01.txt"]);
  });

  it("move a subfolder to another job's main folder carries its files", async () => {
    await ops.pasteFolder(sql, ME, { folderId: 3, targetJobId: 2, targetFolderId: 5, mode: "cut" });
    const f = (await sql.query<{ job_id: number; parent_id: number }>(`select job_id, parent_id from field_folders where id = 3`))[0];
    assert.deepEqual([f.job_id, f.parent_id], [2, 5]);
    assert.equal((await files()).find((x) => x.id === 4)!.job_id, 2);
  });

  it("new folder: unique name, never three levels deep", async () => {
    const a = await ops.newFolder(sql, { jobId: 1, parentId: null, name: "RFIs" });
    assert.equal(a.name, "RFIs (2)");
    await rejects(ops.newFolder(sql, { jobId: 1, parentId: 3, name: "deep" }), /Subfolders hold files/);
  });
});

describe("trash", () => {
  const live = async () => (await sql.query<{ id: number }>(`select id from field_files where deleted_at is null order by id`)).map((r) => Number(r.id));

  it("lists one entry per delete with who and where", async () => {
    await ops.deleteFiles(sql, ME, { fileIds: [2, 3] });
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    const t = await ops.listTrash(sql, { jobId: 1 });
    assert.equal(t.length, 2);
    const file = t.find((x) => x.kind === "file")!;
    assert.deepEqual([file.name, file.from, file.files, file.deletedBy], ["notes.txt", "Contract", 2, ME]);
    const folder = t.find((x) => x.kind === "folder")!;
    assert.deepEqual([folder.name, folder.from, folder.files], ["RFIs", "", 1]);
    assert.deepEqual(await ops.listTrash(sql, { jobId: 2 }), []);
  });

  it("trashed items drop out of normal operations", async () => {
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    await rejects(ops.renameFolder(sql, { folderId: 2, name: "X" }), /gone/);
    await rejects(ops.pasteFiles(sql, ME, { fileIds: [4], targetFolderId: 1, mode: "copy" }), /gone/);
    const again = await ops.newFolder(sql, { jobId: 1, parentId: null, name: "RFIs" });
    assert.equal(again.name, "RFIs");
  });

  it("restore puts a folder back with its files, renaming on collision", async () => {
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    await ops.newFolder(sql, { jobId: 1, parentId: null, name: "RFIs" });
    const [t] = await ops.listTrash(sql, { jobId: 1 });
    const r = await ops.restoreTrash(sql, { batch: t.batch });
    assert.equal(r.name, "RFIs (2)");
    assert.ok((await live()).includes(4));
    const sub = await sql.query<{ parent_id: number; deleted_at: string | null }>(`select parent_id, deleted_at from field_folders where id = 3`);
    assert.deepEqual([Number(sub[0].parent_id), sub[0].deleted_at], [2, null]);
    assert.deepEqual(await ops.listTrash(sql, { jobId: 1 }), []);
  });

  it("restore a subfolder whose parent is gone lands at the job top", async () => {
    await ops.deleteFolder(sql, ME, { folderId: 3 });
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    const sub = (await ops.listTrash(sql, { jobId: 1 })).find((x) => x.name === "Open")!;
    const r = await ops.restoreTrash(sql, { batch: sub.batch });
    assert.equal(r.into, "");
    const f = await sql.query<{ parent_id: number | null }>(`select parent_id from field_folders where id = 3`);
    assert.equal(f[0].parent_id, null);
  });

  it("restore a file whose folder is gone lands in Restored files", async () => {
    await ops.deleteFiles(sql, ME, { fileIds: [4] });
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    const file = (await ops.listTrash(sql, { jobId: 1 })).find((x) => x.kind === "file")!;
    const r = await ops.restoreTrash(sql, { batch: file.batch });
    assert.equal(r.into, ops.RESTORED_FOLDER);
    assert.ok((await live()).includes(4));
  });

  it("restore renames a file when the name is taken again", async () => {
    await ops.deleteFiles(sql, ME, { fileIds: [2, 3] });
    await sql.query(`insert into field_files (job_id, folder_id, filename) values (1, 1, 'notes.txt')`);
    const [t] = await ops.listTrash(sql, { jobId: 1 });
    assert.equal((await ops.restoreTrash(sql, { batch: t.batch })).name, "notes (2).txt");
  });

  it("purge removes the folder, its files and files trashed inside it earlier", async () => {
    await ops.deleteFiles(sql, ME, { fileIds: [4] });
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    const folder = (await ops.listTrash(sql, { jobId: 1 })).find((x) => x.kind === "folder")!;
    await ops.purgeTrash(sql, { batch: folder.batch });
    assert.equal((await sql.query(`select 1 from field_folders where id in (2, 3)`)).length, 0);
    assert.equal((await files()).some((f) => f.id === 4), false);
    await rejects(ops.restoreTrash(sql, { batch: folder.batch }), /not in the trash/);
  });

  it("auto-purge only takes entries older than the period", async () => {
    await ops.deleteFiles(sql, ME, { fileIds: [2, 3] });
    await ops.deleteFolder(sql, ME, { folderId: 2 });
    await sql.query(`update field_files set deleted_at = now() - interval '31 days' where filename = 'notes.txt'`);
    assert.equal(await ops.purgeExpired(sql, 30), 1);
    const t = await ops.listTrash(sql, { jobId: 1 });
    assert.deepEqual(t.map((x) => x.name), ["RFIs"]);
  });

  it("records each automatic retention purge", async () => {
    await pg.exec(`
      create table if not exists job_trash_purge_audit (
        id bigserial primary key,
        shop_id text not null default '',
        batch text not null,
        name text not null default '',
        job_label text not null default '',
        days integer not null,
        purged_at timestamptz not null default now()
      );
      delete from job_trash_purge_audit;
    `);
    await ops.deleteFiles(sql, ME, { fileIds: [2] });
    await sql.query(`update field_files set deleted_at = now() - interval '40 days' where filename = 'notes.txt'`);
    assert.equal(await ops.purgeExpired(sql, 30), 1);
    const rows = await sql.query<{ name: string; days: number; job_label: string }>(
      `select name, days, job_label from job_trash_purge_audit`,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.name, "notes.txt");
    assert.equal(rows[0]?.days, 30);
    assert.equal(rows[0]?.job_label, "2026-000001");
  });
});

