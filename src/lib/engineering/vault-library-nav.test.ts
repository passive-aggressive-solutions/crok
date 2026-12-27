import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { engineeringSearch } from "./desk-tabs.ts";
import {
  canonicalVaultPath,
  expandedForPath,
  folderPathIds,
  parseVaultIdList,
  readVaultScroll,
  vaultBackAction,
  vaultFolderPath,
  vaultLibraryBackState,
  vaultLocationKey,
  vaultScrollFrame,
  vaultScrollReadKeys,
  vaultScrollRestore,
  vaultScrollStorageKey,
  withVaultLibraryFields,
  writeVaultScroll,
  VAULT_LIBRARY_BACK,
} from "./vault-library-nav.ts";

const tree = [
  { id: "3", parentId: null },
  { id: "12", parentId: "3" },
  { id: "40", parentId: "12" },
  { id: "41", parentId: "12" },
  { id: "7", parentId: null },
];

describe("vault folder path", () => {
  it("keeps a root-to-leaf path at any depth and drops junk", () => {
    assert.deepEqual(parseVaultIdList("3,12,40"), ["3", "12", "40"]);
    assert.deepEqual(parseVaultIdList("3/12/40"), ["3", "12", "40"]);
    assert.deepEqual(parseVaultIdList(" 3, no, 12, 12, 0, -1 "), ["3", "12"]);
    assert.deepEqual(parseVaultIdList(["40", "nope", 12]), ["40", "12"]);
    assert.deepEqual(folderPathIds(tree, "40"), ["3", "12", "40"]);
    assert.deepEqual(folderPathIds(tree, "7"), ["7"]);
    assert.deepEqual(folderPathIds(tree, null), []);
    assert.deepEqual(folderPathIds(tree, "missing"), []);
    assert.deepEqual(canonicalVaultPath(tree, ["3", "12", "40"]), ["3", "12", "40"]);
    assert.deepEqual(canonicalVaultPath(tree, ["40"]), ["3", "12", "40"]);
    assert.deepEqual(canonicalVaultPath(tree, ["3", "99", "40"]), ["3", "12", "40"]);
    assert.deepEqual(canonicalVaultPath(tree, ["3", "99"]), ["3"]);
    assert.deepEqual(canonicalVaultPath(tree, ["missing"]), []);
  });

  it("expands the open path plus any other nodes the operator left open", () => {
    assert.deepEqual(expandedForPath(["3", "12", "40"], ["7"]), ["3", "7", "12", "40"]);
    assert.deepEqual(expandedForPath(["3", "12", "40"]), ["3", "12", "40"]);
    const place = withVaultLibraryFields(
      { tab: "library" as const, checkout: "mine" as const },
      { path: ["3", "12", "40"], expanded: ["7", "3"], fileId: "9", view: "preview" },
    );
    assert.deepEqual(place, {
      tab: "library",
      checkout: "mine",
      folder: "3,12,40",
      expand: "3,7",
      file: "9",
      view: "preview",
    });
    assert.deepEqual(withVaultLibraryFields(place, { fileId: null }), {
      tab: "library",
      checkout: "mine",
      folder: "3,12,40",
      expand: "3,7",
    });
    assert.deepEqual(withVaultLibraryFields(place, { path: [], expanded: [] }), {
      tab: "library",
      checkout: "mine",
      file: "9",
      view: "preview",
    });
  });

  it("puts the folder path on the library search and leaves other tabs alone", () => {
    assert.deepEqual(engineeringSearch({ tab: "library", folder: "3,12,40", expand: "7,3", file: "9", view: "preview" }), {
      tab: "library",
      folder: "3,12,40",
      expand: "7,3",
      file: "9",
      view: "preview",
    });
    assert.deepEqual(engineeringSearch({ folder: "40", file: "9" }), { folder: "40", file: "9" });
    assert.deepEqual(engineeringSearch({ tab: "library", folder: "nope", file: "0" }), { tab: "library" });
    assert.deepEqual(engineeringSearch({ tab: "settings", section: "structure", folder: "3", file: "9" }), {
      tab: "settings",
      section: "structure",
    });
    assert.deepEqual(engineeringSearch({ tab: "compare", folder: "3", file: "9" }), { tab: "compare" });
    assert.equal(vaultFolderPath({ pathname: "/engineering", tab: "library", checkout: "mine", folder: "3,12,40" }), "/engineering?tab=library&checkout=mine&folder=3%2C12%2C40");
  });
});

describe("vault scroll memory", () => {
  it("keys session storage by the history location and the folder path", () => {
    const path = vaultFolderPath({ folder: "3,12,40" });
    assert.equal(vaultScrollStorageKey({ path }), `crok.vault.scroll:path:${path}`);
    assert.equal(
      vaultScrollStorageKey({ path, locationKey: "abc" }),
      `crok.vault.scroll:loc:abc:path:${path}`,
    );
    assert.deepEqual(vaultScrollReadKeys({ path, locationKey: "abc" })[0], vaultScrollStorageKey({ path, locationKey: "abc" }));
    const box = new Map<string, string>();
    const storage = {
      getItem: (key: string) => box.get(key) ?? null,
      setItem: (key: string, value: string) => {
        box.set(key, value);
      },
    };
    writeVaultScroll(storage, { path, locationKey: "abc" }, { list: 240.4, tree: 80 });
    assert.deepEqual(readVaultScroll(storage, { path, locationKey: "abc" }), { list: 240, tree: 80 });
    assert.deepEqual(readVaultScroll(storage, { path, locationKey: "other" }), { list: 240, tree: 80 });
    box.set(vaultScrollStorageKey({ path, locationKey: "other" }), "nope");
    assert.equal(readVaultScroll(storage, { path, locationKey: "fresh" })?.list, 240);
    assert.equal(readVaultScroll({ getItem: () => "{", setItem: () => {} }, { path }), null);
    assert.equal(readVaultScroll({ getItem: () => { throw new Error("blocked"); }, setItem: () => {} }, { path }), null);
  });

  it("waits to restore until the list has a range, then clamps", () => {
    assert.equal(vaultScrollRestore(500, 200, 200), null);
    assert.equal(vaultScrollRestore(500, 0, 400), null);
    assert.equal(vaultScrollRestore(500, 900, 200), 500);
    assert.equal(vaultScrollRestore(5000, 900, 200), 700);
    assert.equal(vaultScrollRestore(0, 100, 100), 0);
    assert.deepEqual(vaultScrollFrame({ saved: 500, scrollHeight: 180, clientHeight: 180, rowCount: 0, frames: 0 }), {
      offset: null,
      waiting: true,
    });
    assert.deepEqual(vaultScrollFrame({ saved: 500, scrollHeight: 180, clientHeight: 180, rowCount: 4, frames: 0 }), {
      offset: null,
      waiting: true,
    });
    assert.deepEqual(vaultScrollFrame({ saved: 500, scrollHeight: 180, clientHeight: 180, rowCount: 4, frames: 2 }), {
      offset: 0,
      waiting: false,
    });
    assert.deepEqual(vaultScrollFrame({ saved: 500, scrollHeight: 900, clientHeight: 200, rowCount: 4, frames: 0 }), {
      offset: 500,
      waiting: false,
    });
  });
});

describe("vault back", () => {
  it("uses history when this entry was opened from the library, and the folder URL otherwise", () => {
    const state = vaultLibraryBackState({ key: "item" });
    assert.equal(state.vaultLibraryBack, VAULT_LIBRARY_BACK);
    assert.equal((state as { key?: string }).key, "item");
    assert.equal(vaultBackAction(state), "history");
    assert.equal(vaultBackAction(null), "folder");
    assert.equal(vaultBackAction({ vaultLibraryBack: "other" }), "folder");
    assert.equal(vaultLocationKey({ key: "abc" }), "abc");
    assert.equal(vaultLocationKey({}, "xyz"), "xyz");
    assert.equal(vaultLocationKey(null), null);
  });

  it("pushes the open file and sends Back through history or the folder search", () => {
    const route = readFileSync(new URL("../../routes/engineering.index.tsx", import.meta.url), "utf8");
    const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");
    const browser = readFileSync(new URL("../../components/file-browser.tsx", import.meta.url), "utf8");
    assert.match(route, /mode !== "push"/);
    assert.match(route, /vaultLibraryBackState/);
    assert.match(route, /resetScroll: false/);
    assert.match(desk, /vaultBackAction/);
    assert.match(desk, /history\.back\(\)/);
    assert.match(desk, /onOpenFile/);
    assert.match(browser, /scrollMemory/);
    assert.match(browser, /vaultScrollFrame/);
  });
});
