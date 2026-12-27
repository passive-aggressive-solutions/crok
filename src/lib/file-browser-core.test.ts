import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  applySelection,
  browserCan,
  filesOutsideFolders,
  fixedFolderBlock,
  folderPasteTargetOk,
  quotaIncludesTrash,
  renameLockedBlock,
  sortBrowserItems,
  topFolders,
} from "./file-browser-core.ts";

const plain = { ctrlKey: false, metaKey: false, shiftKey: false };
const toggle = { ctrlKey: true, metaKey: false, shiftKey: false };
const range = { ctrlKey: false, metaKey: false, shiftKey: true };

test("click, toggle, and shift-range match the Jobs explorer", () => {
  const order = ["a", "b", "c", "d"];
  const first = applySelection(order, new Set(), null, "b", plain);
  assert.deepEqual([...first.sel], ["b"]);
  const added = applySelection(order, first.sel, first.anchor, "d", toggle);
  assert.deepEqual([...added.sel].sort(), ["b", "d"]);
  const spanned = applySelection(order, new Set(["b"]), "b", "d", range);
  assert.deepEqual([...spanned.sel], ["b", "c", "d"]);
  const off = applySelection(order, added.sel, "d", "b", toggle);
  assert.deepEqual([...off.sel], ["d"]);
});

test("toolbar lights up from the selection the way Jobs does", () => {
  const base = { canEdit: true, allowNewFolder: true, allowUpload: true, allowPaste: true, picked: 0, pickedFiles: 0, lockedPicked: false, oneLockedFolder: false };
  assert.equal(browserCan(base).download, false);
  assert.equal(browserCan(base).del, false);
  assert.equal(browserCan({ ...base, picked: 2, pickedFiles: 2 }).download, true);
  assert.equal(browserCan({ ...base, picked: 2, pickedFiles: 2 }).del, true);
  assert.equal(browserCan({ ...base, picked: 1, pickedFiles: 0 }).download, false, "a folder alone does not download");
  assert.equal(browserCan({ ...base, canEdit: false, picked: 1, pickedFiles: 1 }).download, true, "view-only can still download");
  assert.equal(browserCan({ ...base, canEdit: false, picked: 1, pickedFiles: 1 }).del, false);
  assert.equal(browserCan({ ...base, picked: 1, lockedPicked: true, oneLockedFolder: true }).cut, false);
  assert.equal(browserCan({ ...base, picked: 1, lockedPicked: true, oneLockedFolder: true }).copy, true);
  assert.equal(browserCan({ ...base, picked: 1, lockedPicked: true, oneLockedFolder: true }).del, false);
  assert.equal(browserCan({ ...base, picked: 1, lockedPicked: true, oneLockedFolder: true }).rename, false);
  assert.equal(browserCan({ ...base, allowNewFolder: false }).newFolder, false);
  assert.equal(browserCan({ ...base, allowUpload: false }).upload, false);
  assert.equal(browserCan({ ...base, allowPaste: false }).paste, false);
  assert.equal(browserCan({ ...base, picked: 2, pickedFiles: 1 }).rename, false);
});

test("fixed folders stay, and a parent that holds one stays", () => {
  assert.equal(fixedFolderBlock([{ kind: "folder", name: "Office", locked: true }]), "Office is a fixed folder. It stays.");
  assert.equal(
    fixedFolderBlock([{ kind: "folder", name: "Jobs", locked: false, holdsLockedName: "Office" }]),
    "Jobs holds the fixed folder Office, so it stays.",
  );
  assert.equal(fixedFolderBlock([{ kind: "file", name: "a.txt", locked: false }]), null);
  assert.equal(renameLockedBlock({ kind: "folder", name: "Transferred", locked: true }), "Transferred is a fixed folder. It keeps its name.");
  assert.equal(renameLockedBlock({ kind: "file", name: "a.txt", locked: false }), null);
});

test("paste refuses a folder inside itself, and nested picks collapse", () => {
  assert.equal(folderPasteTargetOk(["a/b"], "a/b"), false);
  assert.equal(folderPasteTargetOk(["a/b"], "a/b/c"), false);
  assert.equal(folderPasteTargetOk(["a/b"], "a"), true);
  assert.equal(folderPasteTargetOk([], ""), true);
  assert.deepEqual(topFolders(["a", "a/b", "c"]).sort(), ["a", "c"]);
  assert.deepEqual(
    filesOutsideFolders(
      [
        { id: "1", folder: "a" },
        { id: "2", folder: "a/b" },
        { id: "3", folder: "c" },
      ],
      ["a"],
    ).map((f) => f.id),
    ["3"],
  );
});

test("trash keeps counting until it is deleted forever", () => {
  const live = { filesBytes: 400, trashBytes: 0, uploadBytes: 0 };
  assert.equal(quotaIncludesTrash(live), 400);
  const trashed = { filesBytes: 100, trashBytes: 300, uploadBytes: 50 };
  assert.equal(quotaIncludesTrash(trashed), 450);
  assert.ok(quotaIncludesTrash(trashed) > trashed.filesBytes);
});

test("folders sort first, then the chosen column", () => {
  const items = [
    { kind: "file" as const, name: "b.txt", type: "TXT file", size: 10, at: "2020-01-02", by: "Ann" },
    { kind: "folder" as const, name: "zeta", type: "", size: 0, at: "", by: "" },
    { kind: "file" as const, name: "a.txt", type: "TXT file", size: 30, at: "2020-01-01", by: "Bea" },
  ];
  assert.deepEqual(
    sortBrowserItems(items, "name", 1).map((i) => i.name),
    ["zeta", "a.txt", "b.txt"],
  );
  assert.deepEqual(
    sortBrowserItems(items, "size", -1).map((i) => i.name),
    ["zeta", "a.txt", "b.txt"],
  );
});

test("locked folders keep the lock icon and do not print a FIXED tag", () => {
  const ui = readFileSync(join(import.meta.dirname, "..", "components", "file-browser.tsx"), "utf8");
  assert.match(ui, /FolderLock/);
  assert.doesNotMatch(ui, />fixed</);
  assert.match(ui, /fixedFolderBlock/);
  assert.match(ui, /deleteBlock\?\.\(list\)/);
});
