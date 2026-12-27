import { useMemo, useState } from "react";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "@/components/ui/context-menu";
import { Tree } from "@/components/ui/tree";
import { drawingMenuItems, type DrawingMenuId } from "@/lib/engineering/drawing-menu";
import { buildDrawingTree, drawingBranches, type DrawingBranch } from "@/lib/engineering/drawing-tree";
import { drawingLockOpen } from "@/lib/engineering/roles";
import type { DrawingListItem, DrawingRegister } from "@/lib/engineering/store";
import type { Branch } from "@/lib/ui/tree";

type MenuState = {
  x: number;
  y: number;
  items: ContextMenuItem[];
};

function levelOf(register: DrawingRegister): "view" | "edit" | "admin" {
  if (register.canIssue) return "admin";
  if (register.canChange) return "edit";
  return "view";
}

function findFolder(roots: readonly DrawingBranch[], id: string): DrawingBranch | null {
  for (const branch of roots) {
    if (branch.id === id) return branch;
    const child = findFolder(branch.folders, id);
    if (child) return child;
  }
  return null;
}

export function DrawingTreeView({
  register,
  filtering,
  onOpen,
  onAction,
}: {
  register: DrawingRegister;
  filtering: boolean;
  onOpen: (id: string) => void;
  onAction: (id: DrawingMenuId, target: { drawing: DrawingListItem | null; folder: DrawingBranch | null }) => void;
}) {
  const tree = useMemo(
    () => buildDrawingTree(register.folders, register.drawings, { keepEmpty: !filtering }),
    [register.folders, register.drawings, filtering],
  );
  const roots = useMemo(() => drawingBranches(tree.roots), [tree.roots]);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const level = levelOf(register);

  const itemsFor = (drawing: DrawingListItem | null, folder: DrawingBranch | null): ContextMenuItem[] => {
    const lockOpen = drawing ? drawingLockOpen(drawing.checkedOutBy, drawing.checkoutExpiresAt) : false;
    return drawingMenuItems({
      target: drawing ? "drawing" : "folder",
      level,
      canSettings: register.canSettings,
      revisionStatus: drawing?.revisionStatus ?? null,
      hasRevision: Boolean(drawing?.revisionId),
      hasNumber: Boolean(drawing?.drawingNumber),
      lockOpen,
      mine: Boolean(drawing && lockOpen && drawing.checkedOutBy === register.actorUserId),
      ownRevision: Boolean(drawing?.revisionAuthor && drawing.revisionAuthor === register.actorUserId),
    }).map((item) => ({
      id: item.id,
      label: item.label,
      onSelect: () => {
        if ((item.id === "open" || item.id === "history") && drawing) onOpen(drawing.id);
        else onAction(item.id, { drawing, folder });
      },
    }));
  };

  const openMenu = (point: MenuPoint, drawing: DrawingListItem | null, folder: DrawingBranch | null) => {
    const items = itemsFor(drawing, folder);
    if (!items.length) return;
    setMenu({ x: point.clientX, y: point.clientY, items });
  };

  return (
    <>
      <Tree
        label="Drawings"
        testId="drawing-tree"
        roots={roots}
        loose={tree.loose}
        leafId={(row) => row.id}
        leafLabel={(row) => row.drawingNumber || "Drawing"}
        empty="No drawings match."
        folderMoreTestId="folder-more"
        leafMoreTestId="drawing-more"
        onActivateLeaf={(row) => onOpen(row.id)}
        onFolderMenu={(point, branch: Branch<DrawingListItem>) => openMenu(point, null, findFolder(tree.roots, branch.id))}
        onLeafMenu={(point, row) => openMenu(point, row, null)}
        renderLeaf={(row) => {
          const label = row.drawingNumber || "Drawing";
          const out = drawingLockOpen(row.checkedOutBy, row.checkoutExpiresAt);
          return (
            <>
              <button type="button" className="w-28 text-left font-medium" onClick={() => onOpen(row.id)}>
                {label}
              </button>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              <span className="w-24 text-xs uppercase text-muted">{row.status}</span>
              <span className="w-fit text-xs text-muted">{out ? "Out" : "In"}</span>
            </>
          );
        }}
      />
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} testId="drawing-menu" onClose={() => setMenu(null)} /> : null}
    </>
  );
}
