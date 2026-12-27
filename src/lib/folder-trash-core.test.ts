import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TRASH_DAYS,
  IN_TRASH,
  canPurgeTrash,
  checkDeleteLocked,
  checkRenameLocked,
  freeName,
  isPurgeDue,
  purgeAt,
  restoreParent,
  trashDays,
} from "./folder-trash-core.ts";

describe("folder rules shared by every area", () => {
  it("locked folders keep their name and stay, and so does a folder holding one", () => {
    assert.match(checkRenameLocked({ name: "Contract", locked: true }) ?? "", /keeps its name/);
    assert.equal(checkRenameLocked({ name: "Mine", locked: false }), null);
    assert.match(checkDeleteLocked({ name: "Contract", locked: true }) ?? "", /stays/);
    assert.match(checkDeleteLocked({ name: "Mine", locked: false }, [{ name: "Seed", locked: true }]) ?? "", /holds the fixed folder Seed/);
    assert.equal(checkDeleteLocked({ name: "Mine", locked: false }, [{ name: "Sub", locked: false }]), null);
  });
  it("permanent delete is owner, developer, IT admin, or admin on that area", () => {
    const base = { isOwner: false, isDeveloper: false, role: "estimator", access: { job: "edit" } };
    assert.equal(canPurgeTrash(base, "job"), false);
    assert.equal(canPurgeTrash({ ...base, isOwner: true }, "job"), true);
    assert.equal(canPurgeTrash({ ...base, isDeveloper: true }, "job"), true);
    assert.equal(canPurgeTrash({ ...base, role: "admin" }, "job"), false);
    assert.equal(canPurgeTrash({ ...base, role: "it_admin" }, "job"), true);
    assert.equal(canPurgeTrash({ ...base, role: "admin", access: { job: "admin" } }, "job"), true);
    assert.equal(canPurgeTrash({ ...base, access: { job: "admin" } }, "job"), true);
    assert.equal(canPurgeTrash({ ...base, access: { job: "admin" } }), false);
  });
  it("trash period defaults to 30 days and accepts a sane override", () => {
    assert.equal(DEFAULT_TRASH_DAYS, 30);
    assert.equal(trashDays(undefined), 30);
    assert.equal(trashDays("abc"), 30);
    assert.equal(trashDays("0"), 30);
    assert.equal(trashDays("7"), 7);
    const at = "2026-10-01T00:00:00.000Z";
    assert.equal(purgeAt(at, 30).toISOString(), "2026-10-31T00:00:00.000Z");
    assert.equal(isPurgeDue(at, new Date("2026-10-30T23:00:00Z")), false);
    assert.equal(isPurgeDue(at, new Date("2026-10-31T00:00:00Z")), true);
  });
  it("restore goes to the old parent only while it is live", () => {
    assert.equal(restoreParent(5, true), 5);
    assert.equal(restoreParent(5, false), null);
    assert.equal(restoreParent(null, true), null);
  });
  it("collision names", () => {
    assert.equal(freeName("a.txt", ["A.TXT"]), "a (2).txt");
    assert.equal(freeName("a.txt", ["a.txt"], "copy"), "a - Copy.txt");
    assert.equal(freeName("b", ["a"]), "b");
  });
  it("opening a trashed job file says so", () => {
    const src = readFileSync(join(import.meta.dirname, "field-jobs.ts"), "utf8");
    assert.match(src, /if \(row\[0\]\.deleted_at\) throw new Error\(IN_TRASH\)/);
    assert.match(IN_TRASH, /in the trash/);
  });
  it("job file listings skip trashed rows", () => {
    const src = readFileSync(join(import.meta.dirname, "field-jobs.ts"), "utf8");
    assert.doesNotMatch(src, /delete from field_f/);
    for (const m of src.matchAll(/from field_folders where job_id = \$1[^`]*`/g)) assert.match(m[0], /deleted_at is null/, m[0]);
  });
});

describe("My Files uses the same rules", async () => {
  const { isMyFilesLocked, myFilesFolder, trashSummary } = await import("./folder-trash-core.ts");
  it("Office and Transferred are fixed; their subfolders are the user's", () => {
    assert.equal(isMyFilesLocked("Office"), true);
    assert.equal(isMyFilesLocked("Transferred"), true);
    assert.equal(isMyFilesLocked("Transferred/Sam"), false);
    assert.equal(isMyFilesLocked("Bids"), false);
    assert.match(checkRenameLocked(myFilesFolder("Office").folder) ?? "", /keeps its name/);
    const t = myFilesFolder("Transferred", ["Transferred", "Transferred/Sam"]);
    assert.match(checkDeleteLocked(t.folder, t.inside) ?? "", /stays/);
    const b = myFilesFolder("Bids", ["Bids", "Bids/2026", "Office"]);
    assert.equal(checkDeleteLocked(b.folder, b.inside), null);
    assert.equal(b.inside.length, 1);
  });
  it("confirm text counts files and subfolders", () => {
    assert.equal(trashSummary({ files: 2, subfolders: 1 }), "This also moves 2 files and 1 subfolder inside to Trash.");
    assert.equal(trashSummary({ files: 0, subfolders: 0 }), "The folder is empty.");
  });
  it("the office host refuses to rename or delete fixed folders", () => {
    const js = readFileSync(join(import.meta.dirname, "../../scripts/office-session.js"), "utf8");
    assert.match(js, /const MY_FILES_LOCKED = \[OFFICE_FOLDER, "Transferred"\]/);
    assert.match(js, /if \(lockedFolder\(from\)\)/);
    assert.match(js, /if \(lockedFolder\(f\)\)/);
    assert.match(js, /holds the fixed folder/);
  });
});
