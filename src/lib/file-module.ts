/**
 * Shared file-module contract. My Files and the drawing vault both speak this.
 * CROK's built-in levels are none, view, edit, and admin. "Read" in the
 * rollout notes is the view level. The screen hides what the level cannot do.
 * The server still refuses the call.
 */

export type FileLevel = "none" | "view" | "edit" | "admin";

export type FileCaps = {
  browse: boolean;
  search: boolean;
  preview: boolean;
  download: boolean;
  newFolder: boolean;
  upload: boolean;
  rename: boolean;
  cut: boolean;
  copy: boolean;
  paste: boolean;
  move: boolean;
  checkout: boolean;
  trash: boolean;
  restore: boolean;
  emptyTrash: boolean;
  purge: boolean;
  forceUnlock: boolean;
  folderSettings: boolean;
};

export function fileCaps(level: FileLevel): FileCaps {
  const view = level === "view" || level === "edit" || level === "admin";
  const edit = level === "edit" || level === "admin";
  const admin = level === "admin";
  return {
    browse: view,
    search: view,
    preview: view,
    download: view,
    newFolder: edit,
    upload: edit,
    rename: edit,
    cut: edit,
    copy: edit,
    paste: edit,
    move: edit,
    checkout: edit,
    trash: edit,
    restore: admin,
    emptyTrash: admin,
    purge: admin,
    forceUnlock: admin,
    folderSettings: admin,
  };
}

/** Tone names map to CROK theme tokens. A solid chip fills with that token. */
export type FileTone = "ok" | "info" | "warn" | "danger" | "muted" | "accent";

export type FileMarkIcon = "check" | "user" | "users" | "lock" | "draft" | "archive" | "rev";

export type FileMark = {
  text: string;
  tone: FileTone;
  icon: FileMarkIcon;
  /** Solid is a filled chip. Quiet is the words and the icon, with no fill. */
  fill?: "solid" | "quiet";
};

export type FileLegendEntry = {
  tone: FileTone;
  icon: FileMarkIcon;
  label: string;
};

/**
 * What one module hands the browser. The screen still owns React state.
 * These methods are the server calls. Extra columns and actions are optional.
 */
export type FileOp = (...args: unknown[]) => Promise<unknown>;

export type FileModuleAdapter = {
  id: string;
  level: FileLevel;
  list: FileOp;
  read: FileOp;
  write: FileOp;
  rename: FileOp;
  move: FileOp;
  copy: FileOp;
  trash: FileOp;
  restore: FileOp;
  delete: FileOp;
};
