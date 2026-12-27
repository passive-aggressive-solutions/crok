/**
 * Drawing vault rows for the shared file browser.
 * Colors are a status map. The browser does not know what Released means.
 */
import { browserBytes, browserType } from "../file-browser-core.ts";
import type { FileLegendEntry, FileLevel, FileMark, FileTone } from "../file-module.ts";
import { drawingLockOpen } from "./roles.ts";
import { UNKNOWN_PERSON, UNKNOWN_USER, shopPersonLabel } from "./shop-person.ts";
import type { DrawingListItem, DrawingRegister } from "./store.ts";

export type VaultFolder = { id: string; parentId: string | null; name: string };

export type VaultTreeNode = {
  id: string;
  name: string;
  parentId: string | null;
  mine: boolean;
  children: VaultTreeNode[];
};

export type VaultFileRow = {
  id: string;
  folderId: string | null;
  name: string;
  type: string;
  size: number;
  sizeLabel: string;
  at: string;
  by: string;
  status: FileMark;
  rev: FileMark;
  /** Left bar for a live check-out or an overdue lock. */
  rail: FileTone | null;
  dim: boolean;
  dwg: boolean;
  drawing: DrawingListItem;
};

export const VAULT_LEGEND: FileLegendEntry[] = [
  { tone: "ok", icon: "check", label: "Released" },
  { tone: "info", icon: "user", label: "Checked out by you" },
  { tone: "warn", icon: "users", label: "Checked out by someone else" },
  { tone: "danger", icon: "lock", label: "Locked or overdue" },
  { tone: "muted", icon: "draft", label: "Draft or old revision" },
  { tone: "accent", icon: "rev", label: "Current revision" },
];

/** Drawing number, then title only when it is present. No empty separators. */
export function vaultRowLabel(input: {
  drawingNumber?: string | null;
  title?: string | null;
  filename?: string | null;
}): string {
  const number = (input.drawingNumber ?? "").trim();
  const title = (input.title ?? "").trim();
  const filename = (input.filename ?? "").trim();
  const head = number || filename || "Drawing";
  if (title && title !== head) return `${head} · ${title}`;
  return head;
}

export function vaultLevel(register: Pick<DrawingRegister, "canIssue" | "canChange">): FileLevel {
  if (register.canIssue) return "admin";
  if (register.canChange) return "edit";
  return "view";
}

export function vaultFileStatus(input: {
  status: string;
  revisionStatus: string | null;
  checkedOutBy: string | null;
  checkoutExpiresAt: string | null;
  checkedOutByName?: string | null;
  legalHold: boolean;
  actorUserId: string;
  now?: number;
}): FileMark {
  const now = input.now ?? Date.now();
  const holder = (input.checkedOutBy ?? "").trim();
  const open = holder ? drawingLockOpen(holder, input.checkoutExpiresAt, now) : false;
  const who = shopPersonLabel(input.checkedOutByName) ?? UNKNOWN_PERSON;
  if (holder && !open) {
    return { text: `Overdue · ${holder === input.actorUserId ? "you" : who}`, tone: "danger", icon: "lock", fill: "solid" };
  }
  if (open && holder === input.actorUserId) return { text: "Checked out by you", tone: "info", icon: "user", fill: "solid" };
  if (open) return { text: `Checked out by ${who}`, tone: "warn", icon: "users", fill: "solid" };
  if (input.legalHold) return { text: "Locked", tone: "danger", icon: "lock", fill: "solid" };
  const rev = (input.revisionStatus ?? "").toLowerCase();
  const status = (input.status ?? "").toLowerCase();
  if (rev === "issued" || status === "issued" || status === "released") return { text: "Released", tone: "ok", icon: "check", fill: "solid" };
  if (rev === "superseded" || status === "superseded") return { text: "Superseded", tone: "muted", icon: "archive", fill: "quiet" };
  if (status === "obsolete" || rev === "obsolete") return { text: "Obsolete", tone: "muted", icon: "archive", fill: "quiet" };
  if (rev === "approved" || status === "approved") return { text: "Approved", tone: "accent", icon: "check", fill: "solid" };
  if (rev === "review" || status === "review") return { text: "Review", tone: "accent", icon: "draft", fill: "solid" };
  if (status === "wip" || rev === "wip") return { text: "WIP", tone: "muted", icon: "draft", fill: "solid" };
  if (rev === "draft" || status === "draft" || status === "") return { text: "Draft", tone: "muted", icon: "draft", fill: "solid" };
  return { text: input.revisionStatus || input.status || "In", tone: "muted", icon: "draft", fill: "solid" };
}

export function vaultRevMark(label: string, current: boolean): FileMark {
  const text = label.trim() || "—";
  return { text, tone: current ? "accent" : "muted", icon: "rev", fill: current ? "solid" : "quiet" };
}

function childrenOf(folders: readonly VaultFolder[]): Map<string | null, VaultFolder[]> {
  const map = new Map<string | null, VaultFolder[]>();
  for (const folder of folders) {
    const key = folder.parentId;
    const list = map.get(key) ?? [];
    list.push(folder);
    map.set(key, list);
  }
  return map;
}

/** Folders that hold a drawing checked out by this person, including parents. */
export function vaultMineFolders(
  folders: readonly VaultFolder[],
  drawings: readonly DrawingListItem[],
  actorUserId: string,
  now = Date.now(),
): Set<string> {
  const kids = childrenOf(folders);
  const direct = new Set<string>();
  for (const drawing of drawings) {
    if (!drawing.folderId) continue;
    if (drawing.checkedOutBy === actorUserId && drawingLockOpen(drawing.checkedOutBy, drawing.checkoutExpiresAt, now)) {
      direct.add(drawing.folderId);
    }
  }
  const marked = new Set<string>();
  const walk = (id: string): boolean => {
    let mine = direct.has(id);
    for (const child of kids.get(id) ?? []) {
      if (walk(child.id)) mine = true;
    }
    if (mine) marked.add(id);
    return mine;
  };
  for (const folder of kids.get(null) ?? []) walk(folder.id);
  return marked;
}

export function vaultTree(
  folders: readonly VaultFolder[],
  drawings: readonly DrawingListItem[],
  actorUserId: string,
  now = Date.now(),
): VaultTreeNode[] {
  const mine = vaultMineFolders(folders, drawings, actorUserId, now);
  const kids = childrenOf(folders);
  const walk = (folder: VaultFolder): VaultTreeNode => ({
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId,
    mine: mine.has(folder.id),
    children: (kids.get(folder.id) ?? []).map(walk),
  });
  return (kids.get(null) ?? []).map(walk);
}

function fileRow(drawing: DrawingListItem, actorUserId: string, now: number): VaultFileRow {
  const filename = drawing.filename || `${drawing.drawingNumber || "drawing"}.dwg`;
  const status = vaultFileStatus({
    status: drawing.status,
    revisionStatus: drawing.revisionStatus,
    checkedOutBy: drawing.checkedOutBy,
    checkoutExpiresAt: drawing.checkoutExpiresAt,
    checkedOutByName: drawing.checkedOutByName,
    legalHold: drawing.legalHold,
    actorUserId,
    now,
  });
  const size = drawing.sizeBytes ?? 0;
  return {
    id: drawing.id,
    folderId: drawing.folderId,
    name: vaultRowLabel({ drawingNumber: drawing.drawingNumber, title: drawing.title, filename }),
    type: browserType(filename, "application/octet-stream"),
    size,
    sizeLabel: size ? browserBytes(size) : "",
    at: drawing.modifiedAt ?? drawing.checkedOutAt ?? "",
    by: drawing.revisionAuthor ? (shopPersonLabel(drawing.revisionAuthorName) ?? UNKNOWN_USER) : "",
    status,
    rev: vaultRevMark(drawing.revisionLabel ?? "", status.icon !== "archive"),
    rail: status.tone === "info" || status.tone === "warn" || status.tone === "danger" ? status.tone : null,
    dim: status.icon === "archive",
    dwg: filename.toLowerCase().endsWith(".dwg"),
    drawing,
  };
}

export function vaultEntries(input: {
  folders: readonly VaultFolder[];
  drawings: readonly DrawingListItem[];
  folderId: string | null;
  searching: boolean;
  actorUserId: string;
  now?: number;
}): { folders: { id: string; name: string; mine: boolean }[]; files: VaultFileRow[] } {
  const now = input.now ?? Date.now();
  const mine = vaultMineFolders(input.folders, input.drawings, input.actorUserId, now);
  const folders = input.searching
    ? []
    : input.folders
        .filter((folder) => (folder.parentId ?? null) === input.folderId)
        .map((folder) => ({ id: folder.id, name: folder.name, mine: mine.has(folder.id) }));
  const files = (input.searching ? input.drawings : input.drawings.filter((row) => (row.folderId ?? null) === input.folderId)).map((row) =>
    fileRow(row, input.actorUserId, now),
  );
  return { folders, files };
}
