// node:path is loaded on demand. jobs.ts reaches this file from the client route
// tree, and a top-level node:path import crashes the dev client before hydration.
function pathJoin(...parts: string[]): string {
  if (typeof window !== "undefined") throw new Error("Attachment paths are read on the server.");
  const path = process.getBuiltinModule?.("node:path") as { join: (...p: string[]) => string } | undefined;
  if (!path) throw new Error("node:path is not available.");
  return path.join(...parts);
}

type Env = Record<string, string | undefined>;

/**
 * Directory for attachment disk copies.
 *
 * `CROK_ATTACH_DIR` wins. Otherwise files go under `CROK_DATA_DIR/files`, which
 * the hardened service may write (`ReadWritePaths=/var/lib/crok`). With neither
 * set (local dev) the copy lives in `data/attachments` under the working directory.
 */
export function attachmentDir(env: Env = process.env, cwd = process.cwd()): string {
  const explicit = env.CROK_ATTACH_DIR?.trim();
  if (explicit) return explicit;
  const data = env.CROK_DATA_DIR?.trim();
  if (data) return pathJoin(data, "files");
  return pathJoin(cwd, "data", "attachments");
}

/** Root for older on-disk logo copies (read-only). Same data directory, not the attachment folder. */
export function legacyDataDir(env: Env = process.env, cwd = process.cwd()): string {
  const data = env.CROK_DATA_DIR?.trim();
  if (data) return data;
  return pathJoin(cwd, "data");
}
