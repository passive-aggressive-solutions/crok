export type DrawingMenuId =
  | "open"
  | "preview"
  | "history"
  | "download"
  | "copy-number"
  | "compare"
  | "checkout"
  | "checkin"
  | "undo-checkout"
  | "new-revision"
  | "submit"
  | "approve"
  | "issue"
  | "rename"
  | "properties"
  | "move-folder"
  | "add-here"
  | "delete"
  | "force-unlock"
  | "purge"
  | "holds"
  | "move-state"
  | "rename-folder"
  | "move-folder-under"
  | "remove-folder";

export type DrawingMenuItem = { id: DrawingMenuId; label: string };

export function drawingMenuItems(input: {
  target: "drawing" | "folder";
  level: "view" | "edit" | "admin";
  canSettings: boolean;
  revisionStatus: string | null;
  hasRevision: boolean;
  hasNumber: boolean;
  lockOpen: boolean;
  mine: boolean;
  ownRevision: boolean;
}): DrawingMenuItem[] {
  if (input.target === "folder") {
    const items: DrawingMenuItem[] = [];
    if (input.level === "edit" || input.level === "admin") items.push({ id: "add-here", label: "Add file here" });
    if (input.level === "admin") {
      items.push(
        { id: "rename-folder", label: "Rename folder" },
        { id: "move-folder-under", label: "Move folder" },
        { id: "remove-folder", label: "Remove folder" },
      );
    }
    return items;
  }
  const items: DrawingMenuItem[] = [{ id: "open", label: "Open" }, { id: "history", label: "History" }];
  if (input.hasRevision) {
    items.push({ id: "preview", label: "Preview" }, { id: "download", label: "Download" }, { id: "compare", label: "Compare" });
  }
  if (input.hasNumber) items.push({ id: "copy-number", label: "Copy number" });
  if (input.level === "view" && !input.canSettings) return items;
  if (input.level === "edit" || input.level === "admin") {
    if (!input.lockOpen) items.push({ id: "checkout", label: "Check out" });
    if (input.mine) {
      items.push(
        { id: "checkin", label: "Check in" },
        { id: "undo-checkout", label: "Undo checkout" },
        { id: "new-revision", label: "New revision" },
      );
    } else if (input.level === "admin" && input.lockOpen) {
      items.push({ id: "undo-checkout", label: "Undo checkout" });
    }
    if (input.revisionStatus === "draft") items.push({ id: "submit", label: "Submit" });
    if (input.level === "admin" && input.revisionStatus === "review" && !input.ownRevision) {
      items.push({ id: "approve", label: "Approve" });
    }
    if (input.level === "admin" && input.revisionStatus === "approved" && !input.ownRevision) {
      items.push({ id: "issue", label: "Issue" });
    }
    items.push(
      { id: "rename", label: "Rename" },
      { id: "properties", label: "Edit properties" },
      { id: "move-folder", label: "Move to folder" },
    );
  }
  if (input.level === "admin") {
    items.push({ id: "delete", label: "Delete" }, { id: "move-state", label: "Move state" });
    if (input.lockOpen && !input.mine) items.push({ id: "force-unlock", label: "Force unlock" });
  } else if (input.canSettings) {
    items.push({ id: "delete", label: "Delete" });
  }
  if (input.level === "admin" || input.canSettings) {
    items.push({ id: "purge", label: "Purge" }, { id: "holds", label: "Holds" });
  }
  return items;
}
