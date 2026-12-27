import type { DrawingListItem } from "./store.ts";
import { buildFolderTree, type Branch, type FolderRef } from "../ui/tree.ts";

export type TreeFolder = FolderRef;

export type DrawingBranch = {
  id: string;
  name: string;
  folders: DrawingBranch[];
  drawings: DrawingListItem[];
};

function asDrawing(branch: Branch<DrawingListItem>): DrawingBranch {
  return {
    id: branch.id,
    name: branch.name,
    folders: branch.folders.map(asDrawing),
    drawings: branch.leaves,
  };
}

/** Group drawings under the vault folders. Loose drawings have no folder. */
export function buildDrawingTree(
  folders: readonly TreeFolder[],
  drawings: readonly DrawingListItem[],
  opts?: { keepEmpty?: boolean },
): { roots: DrawingBranch[]; loose: DrawingListItem[] } {
  const tree = buildFolderTree(folders, drawings, {
    folderId: (row) => row.folderId,
    compareLeaf: (a, b) => (a.drawingNumber || a.title).localeCompare(b.drawingNumber || b.title),
    keepEmpty: opts?.keepEmpty,
  });
  return { roots: tree.roots.map(asDrawing), loose: tree.loose };
}

export function drawingBranches(roots: readonly DrawingBranch[]): Branch<DrawingListItem>[] {
  return roots.map(function asBranch(branch: DrawingBranch): Branch<DrawingListItem> {
    return {
      id: branch.id,
      name: branch.name,
      folders: branch.folders.map(asBranch),
      leaves: branch.drawings,
    };
  });
}
