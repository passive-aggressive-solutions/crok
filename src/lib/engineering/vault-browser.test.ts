import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DrawingListItem } from "./store.ts";
import { vaultEntries, vaultFileStatus, vaultLevel, vaultMineFolders, vaultRevMark, vaultRowLabel, vaultTree } from "./vault-browser.ts";

function row(over: Partial<DrawingListItem> & Pick<DrawingListItem, "id">): DrawingListItem {
  return {
    fieldJobId: null,
    jobNumber: "",
    drawingNumber: "E-1",
    title: "Panel",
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
    revisionLabel: "A",
    filename: "panel.dwg",
    sizeBytes: 1200,
    modifiedAt: "2026-01-02T15:00:00.000Z",
    ...over,
  };
}

const now = Date.parse("2026-06-01T12:00:00.000Z");

describe("vault file status", () => {
  const base = {
    status: "draft",
    revisionStatus: "draft",
    checkedOutBy: null,
    checkoutExpiresAt: null,
    legalHold: false,
    actorUserId: "ada",
    now,
  };

  it("pairs each state with a tone and an icon", () => {
    assert.deepEqual(vaultFileStatus({ ...base, status: "issued", revisionStatus: "issued" }), {
      text: "Released",
      tone: "ok",
      icon: "check",
      fill: "solid",
    });
    assert.equal(
      vaultFileStatus({ ...base, checkedOutBy: "ada", checkoutExpiresAt: "2026-06-02T12:00:00.000Z" }).tone,
      "info",
    );
    assert.equal(
      vaultFileStatus({
        ...base,
        checkedOutBy: "bea",
        checkedOutByName: "Bea Stone",
        checkoutExpiresAt: "2026-06-02T12:00:00.000Z",
      }).text,
      "Checked out by Bea Stone",
    );
    assert.equal(
      vaultFileStatus({
        ...base,
        checkedOutBy: "e04adb8d-7489-4c1a-9b2e-0123456789ab",
        checkoutExpiresAt: "2026-06-02T12:00:00.000Z",
      }).text,
      "Checked out by a teammate",
    );
    assert.equal(vaultRowLabel({ drawingNumber: "1265E000002", title: "Panel", filename: "panel.dwg" }), "1265E000002 · Panel");
    assert.equal(vaultRowLabel({ drawingNumber: "1265E000002", title: "", filename: "panel.dwg" }), "1265E000002");
    assert.equal(vaultRowLabel({ drawingNumber: "", title: "", filename: "panel.dwg" }), "panel.dwg");
    assert.equal(
      vaultFileStatus({ ...base, checkedOutBy: "bea", checkoutExpiresAt: "2026-05-01T12:00:00.000Z" }).tone,
      "danger",
    );
    assert.equal(vaultFileStatus({ ...base, legalHold: true }).text, "Locked");
    assert.equal(vaultFileStatus({ ...base, revisionStatus: "superseded", status: "superseded" }).fill, "quiet");
    assert.equal(vaultFileStatus(base).fill, "solid");
    assert.equal(vaultRevMark("B", true).tone, "accent");
    assert.equal(vaultRevMark("B", true).fill, "solid");
    assert.equal(vaultRevMark("A", false).tone, "muted");
    assert.equal(vaultRevMark("A", false).fill, "quiet");
  });

  it("marks a folder when it holds a drawing checked out by you", () => {
    const folders = [
      { id: "a", parentId: null, name: "Customers" },
      { id: "b", parentId: "a", name: "North" },
    ];
    const drawings = [row({ id: "1", folderId: "b", checkedOutBy: "ada", checkoutExpiresAt: "2026-06-02T12:00:00.000Z" })];
    const mine = vaultMineFolders(folders, drawings, "ada", now);
    assert.equal(mine.has("b"), true);
    assert.equal(mine.has("a"), true);
    const tree = vaultTree(folders, drawings, "ada", now);
    assert.equal(tree[0]!.mine, true);
    assert.equal(tree[0]!.children[0]!.mine, true);
    const shown = vaultEntries({
      folders,
      drawings,
      folderId: "b",
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.equal(shown.files.length, 1);
    assert.equal(shown.files[0]!.dwg, true);
    assert.equal(shown.files[0]!.status.tone, "info");
    assert.equal(shown.files[0]!.rail, "info");
    assert.equal(shown.files[0]!.rev.tone, "accent");
    const old = vaultEntries({
      folders,
      drawings: [row({ id: "9", folderId: "b", status: "superseded", revisionStatus: "superseded" })],
      folderId: "b",
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.equal(old.files[0]!.dim, true);
    assert.equal(old.files[0]!.rail, null);
    assert.equal(old.files[0]!.rev.tone, "muted");
    assert.equal(vaultLevel({ canIssue: false, canChange: false }), "view");
    assert.equal(vaultLevel({ canIssue: false, canChange: true }), "edit");
    assert.equal(vaultLevel({ canIssue: true, canChange: true }), "admin");
  });

  it("opens one folder without listing sibling drawings", () => {
    const folders = [
      { id: "conveyor", parentId: null, name: "Conveyor" },
      { id: "frod", parentId: "conveyor", name: "Frod" },
      { id: "gram", parentId: "conveyor", name: "GraMcracker" },
      { id: "fresh", parentId: "conveyor", name: "New folder" },
    ];
    const drawings = [
      row({ id: "1", folderId: "frod", drawingNumber: "Frod-1" }),
      row({ id: "2", folderId: "gram", drawingNumber: "Gram-1" }),
      row({ id: "3", folderId: "conveyor", drawingNumber: "Conv-1" }),
    ];
    const shown = vaultEntries({
      folders,
      drawings,
      folderId: "fresh",
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.deepEqual(shown.files, []);
    assert.deepEqual(shown.folders, []);
    const parent = vaultEntries({
      folders,
      drawings,
      folderId: "conveyor",
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.deepEqual(parent.folders.map((folder) => folder.name).sort(), ["Frod", "GraMcracker", "New folder"]);
    assert.deepEqual(parent.files.map((file) => file.name), ["Conv-1 · Panel"]);
  });

  it("puts the employee name in Modified by, or Unknown user when there is no match", () => {
    const named = vaultEntries({
      folders: [],
      drawings: [row({ id: "1", revisionAuthor: "e04adb8d-7489-4c1a-9b2e-0123456789ab", revisionAuthorName: "Ada Cole" })],
      folderId: null,
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.equal(named.files[0]!.by, "Ada Cole");
    const unknown = vaultEntries({
      folders: [],
      drawings: [row({ id: "2", revisionAuthor: "e04adb8d-7489-4c1a-9b2e-0123456789ab" })],
      folderId: null,
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.equal(unknown.files[0]!.by, "Unknown user");
    const empty = vaultEntries({
      folders: [],
      drawings: [row({ id: "3", revisionAuthor: null })],
      folderId: null,
      searching: false,
      actorUserId: "ada",
      now,
    });
    assert.equal(empty.files[0]!.by, "");
  });
});
