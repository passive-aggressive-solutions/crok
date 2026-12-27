import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { applyTreeKey, buildFolderTree, filterFolderTree, toggleClosed, visibleTreeRows, type Branch } from "./tree.ts";

type Leaf = { id: string; text: string };

const north: Branch<Leaf> = {
  id: "b",
  name: "North",
  folders: [],
  leaves: [
    { id: "e2", text: "Panel" },
    { id: "e1", text: "Yard" },
  ],
};
const roots: Branch<Leaf>[] = [
  { id: "a", name: "Customers", folders: [north], leaves: [] },
  { id: "c", name: "Empty", folders: [], leaves: [] },
];
const loose: Leaf[] = [{ id: "loose", text: "Loose" }];
const leafId = (row: Leaf) => row.id;

describe("folder tree", () => {
  it("groups leaves, sorts them, and drops empty folders when asked", () => {
    const tree = buildFolderTree(
      [
        { id: "a", parentId: null, name: "Customers" },
        { id: "b", parentId: "a", name: "North" },
        { id: "c", parentId: null, name: "Empty" },
      ],
      [
        { id: "e2", text: "Panel", folder: "b" },
        { id: "e1", text: "Yard", folder: "b" },
        { id: "loose", text: "Loose", folder: null },
      ],
      {
        folderId: (row) => row.folder,
        compareLeaf: (a, b) => a.text.localeCompare(b.text),
        keepEmpty: false,
      },
    );
    assert.deepEqual(
      tree.roots.map((row) => row.name),
      ["Customers"],
    );
    assert.deepEqual(
      tree.roots[0]!.folders[0]!.leaves.map((row) => row.text),
      ["Panel", "Yard"],
    );
    assert.equal(tree.loose[0]!.text, "Loose");
  });

  it("filters leaves and keeps an empty folder when the query is blank", () => {
    const blank = filterFolderTree({ roots, loose }, { query: "  ", leafText: (row) => row.text });
    assert.deepEqual(
      blank.roots.map((row) => row.name),
      ["Customers", "Empty"],
    );
    const panel = filterFolderTree({ roots, loose }, { query: "panel", leafText: (row) => row.text });
    assert.equal(panel.roots.length, 1);
    assert.equal(panel.roots[0]!.folders[0]!.leaves.length, 1);
    assert.equal(panel.roots[0]!.folders[0]!.leaves[0]!.id, "e2");
    assert.equal(panel.loose.length, 0);
    const named = filterFolderTree({ roots, loose }, { query: "north", leafText: (row) => row.text });
    assert.equal(named.roots[0]!.folders[0]!.leaves.length, 2);
    const none = filterFolderTree({ roots, loose }, { query: "missing", leafText: (row) => row.text });
    assert.deepEqual(none.roots, []);
    assert.deepEqual(none.loose, []);
  });

  it("expands, collapses, and moves with the arrow keys", () => {
    let closed = new Set<string>();
    let focus: string | null = null;
    const step = (key: string) => {
      const result = applyTreeKey({ key, roots, loose, closed, focusKey: focus, leafId });
      assert.ok(result);
      closed = result.closed;
      focus = result.focusKey;
      return result;
    };
    step("ArrowDown");
    assert.equal(focus, "folder:a");
    step("ArrowRight");
    assert.equal(focus, "folder:b");
    step("ArrowRight");
    assert.equal(focus, "leaf:e2");
    step("ArrowDown");
    assert.equal(focus, "leaf:e1");
    step("ArrowLeft");
    assert.equal(focus, "folder:b");
    step("ArrowLeft");
    assert.equal(closed.has("b"), true);
    assert.equal(
      visibleTreeRows(roots, loose, closed, leafId).some((row) => row.id === "e2"),
      false,
    );
    assert.equal(toggleClosed(closed, "b").has("b"), false);
    step("ArrowRight");
    assert.equal(closed.has("b"), false);
    const opened = applyTreeKey({ key: "Enter", roots, loose, closed, focusKey: "leaf:e1", leafId });
    assert.equal(opened?.activateId, "e1");
    assert.equal(applyTreeKey({ key: "ContextMenu", roots, loose, closed, focusKey: focus, leafId }), null);
  });
});

describe("ui reuse doc", () => {
  it("is linked from the agent instructions", () => {
    const root = new URL("../../../", import.meta.url);
    const agents = readFileSync(new URL("AGENTS.md", root), "utf8");
    const coder = readFileSync(new URL("opencode.json", root), "utf8");
    const doc = readFileSync(new URL("docs/ui-reuse.md", root), "utf8");
    assert.match(agents, /docs\/ui-reuse\.md/);
    assert.match(coder, /docs\/ui-reuse\.md/);
    assert.match(doc, /Tree/);
    assert.match(doc, /ContextMenu/);
    assert.match(doc, /Dialog/);
    assert.match(doc, /Popover/);
    assert.match(doc, /w-fit/);
  });
});
