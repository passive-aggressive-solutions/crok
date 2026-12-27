import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drawingMenuItems } from "./drawing-menu.ts";
import { buildDrawingTree } from "./drawing-tree.ts";
import type { DrawingListItem } from "./store.ts";

function leaf(over: Partial<DrawingListItem> & Pick<DrawingListItem, "id" | "drawingNumber">): DrawingListItem {
  return {
    fieldJobId: null,
    jobNumber: "",
    title: "",
    discipline: "",
    status: "draft",
    checkedOutBy: null,
    checkedOutAt: null,
    checkoutExpiresAt: null,
    legalHold: false,
    revisionId: "1",
    revisionStatus: "draft",
    revisionAuthor: "ada",
    hasPlot: false,
    folderId: null,
    ...over,
  };
}

describe("drawing folder tree", () => {
  const folders = [
    { id: "a", parentId: null, name: "Customers" },
    { id: "b", parentId: "a", name: "North" },
    { id: "c", parentId: null, name: "Empty" },
  ];

  it("nests drawings under folders and keeps a drawing with no folder at the root", () => {
    const tree = buildDrawingTree(folders, [
      leaf({ id: "1", drawingNumber: "E-2", folderId: "b", title: "Panel" }),
      leaf({ id: "2", drawingNumber: "E-1", folderId: "b" }),
      leaf({ id: "3", drawingNumber: "LOOSE", title: "Yard" }),
    ]);
    assert.deepEqual(
      tree.roots.map((row) => row.name),
      ["Customers", "Empty"],
    );
    assert.equal(tree.roots[0]!.folders[0]!.name, "North");
    assert.deepEqual(
      tree.roots[0]!.folders[0]!.drawings.map((row) => row.drawingNumber),
      ["E-1", "E-2"],
    );
    assert.equal(tree.loose[0]!.drawingNumber, "LOOSE");
    const filtered = buildDrawingTree(folders, [leaf({ id: "1", drawingNumber: "E-2", folderId: "b" })], { keepEmpty: false });
    assert.deepEqual(
      filtered.roots.map((row) => row.name),
      ["Customers"],
    );
    assert.equal(filtered.roots[0]!.folders[0]!.name, "North");
  });
});

describe("drawing context menu", () => {
  const base = {
    target: "drawing" as const,
    revisionStatus: "draft",
    hasRevision: true,
    hasNumber: true,
    lockOpen: false,
    mine: false,
    ownRevision: false,
    canSettings: false,
  };

  it("hides edit and admin actions from a view role", () => {
    const ids = drawingMenuItems({ ...base, level: "view" }).map((row) => row.id);
    assert.deepEqual(ids, ["open", "history", "preview", "download", "compare", "copy-number"]);
    assert.equal(drawingMenuItems({ ...base, level: "view", target: "folder" }).length, 0);
  });

  it("gives edit check-out and submit, and keeps approve off", () => {
    const ids = drawingMenuItems({ ...base, level: "edit" }).map((row) => row.id);
    assert.ok(ids.includes("checkout"));
    assert.ok(ids.includes("submit"));
    assert.equal(ids.includes("approve"), false);
    assert.equal(ids.includes("delete"), false);
    assert.ok(ids.includes("rename"));
    const mine = drawingMenuItems({ ...base, level: "edit", lockOpen: true, mine: true }).map((row) => row.id);
    assert.equal(mine.includes("checkout"), false);
    assert.ok(mine.includes("checkin"));
    assert.ok(mine.includes("undo-checkout"));
    assert.ok(mine.includes("new-revision"));
  });

  it("gives admin delete, force unlock, holds, and folder tools", () => {
    const ids = drawingMenuItems({
      ...base,
      level: "admin",
      lockOpen: true,
      mine: false,
      revisionStatus: "review",
      ownRevision: false,
    }).map((row) => row.id);
    assert.ok(ids.includes("approve"));
    assert.ok(ids.includes("delete"));
    assert.ok(ids.includes("force-unlock"));
    assert.ok(ids.includes("undo-checkout"));
    assert.ok(ids.includes("purge"));
    assert.ok(ids.includes("holds"));
    assert.ok(ids.includes("move-state"));
    const folders = drawingMenuItems({ ...base, target: "folder", level: "admin" }).map((row) => row.id);
    assert.deepEqual(folders, ["add-here", "rename-folder", "move-folder-under", "remove-folder"]);
    const editFolder = drawingMenuItems({ ...base, target: "folder", level: "edit" }).map((row) => row.id);
    assert.deepEqual(editFolder, ["add-here"]);
  });
});
