/**
 * My Files adapter. The cubby calls stay the same functions the screen already used.
 * The signed-in person is the only reader of this cubby, so the level is admin
 * for their own files. Permanent delete still asks for step-up in the screen.
 */
import {
  copyFile,
  createFolder,
  cubbyIndex,
  cubbySearch,
  cubbyTrash,
  deleteFile,
  deleteFolder,
  fileLink,
  moveFile,
  renameFile,
  renameFolder,
  restoreFile,
  startUpload,
} from "./cubby.ts";
import { purgeMyFile } from "./cubby-purge.ts";
import { fileCaps, type FileModuleAdapter, type FileOp } from "./file-module.ts";

export const myFilesModule = {
  id: "my-files",
  level: "admin" as const,
  caps: fileCaps("admin"),
  columns: [] as const,
  legend: [] as const,
  list: cubbyIndex,
  search: cubbySearch,
  read: fileLink,
  write: startUpload,
  renameFile,
  renameFolder,
  newFolder: createFolder,
  move: moveFile,
  copy: copyFile,
  trashFile: deleteFile,
  trashFolder: deleteFolder,
  restore: restoreFile,
  remove: purgeMyFile,
  trash: cubbyTrash,
};

/** The shared adapter shape. Rename is one slot; the screen still picks file or folder. */
const op = (fn: unknown): FileOp => fn as FileOp;

export const myFilesAdapter: FileModuleAdapter = {
  id: myFilesModule.id,
  level: myFilesModule.level,
  list: op(cubbyIndex),
  read: op(fileLink),
  write: op(startUpload),
  rename: op(renameFile),
  move: op(moveFile),
  copy: op(copyFile),
  trash: op(deleteFile),
  restore: op(restoreFile),
  delete: op(purgeMyFile),
};
