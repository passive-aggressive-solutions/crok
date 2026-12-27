/**
 * Folder import reads a path that is already mounted on the files host.
 * CROK_DRAWING_IMPORT_ROOTS is a colon-separated allowlist. A path outside
 * that list, a `..` segment, or a link that resolves outside the root is refused.
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";

export const IMPORT_FILE_CAP = 2000;

export function importRootsFromEnv(env: Record<string, string | undefined>): string[] {
  return (env.CROK_DRAWING_IMPORT_ROOTS ?? "")
    .split(/[:\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Relative vault path. Absolute paths, drive letters, and `..` are refused. */
export function safeRelative(raw: string): string | null {
  if (raw.includes("\0")) return null;
  const cleaned = raw.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) return null;
  const parts = cleaned.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) return null;
  if (parts.some((part) => part === ".." || part.includes("\0"))) return null;
  const joined = parts.join("/");
  if (joined.length > 400) return null;
  return joined;
}

function inside(root: string, candidate: string): boolean {
  const base = root.endsWith(path.sep) ? root : root + path.sep;
  return candidate === root || candidate.startsWith(base);
}

/**
 * Resolve `requested` and require the real path to sit under one allowlisted root.
 * The returned path is the real directory, not the text the person typed.
 */
export async function resolveImportRoot(roots: readonly string[], requested: string): Promise<string> {
  if (roots.length === 0) throw new Error("No import root is configured on the files host.");
  if (!requested || requested.includes("\0") || !path.isAbsolute(requested)) {
    throw new Error("Import path has to be an absolute path on the files host.");
  }
  const normalized = path.resolve(requested);
  const realRoots: string[] = [];
  for (const root of roots) {
    if (!path.isAbsolute(root)) throw new Error("An import root has to be an absolute path.");
    realRoots.push(await realpath(path.resolve(root)));
  }
  let realRequested: string;
  try {
    realRequested = await realpath(normalized);
  } catch {
    throw new Error("That import folder is not on the files host.");
  }
  if (!realRoots.some((root) => inside(root, realRequested))) {
    throw new Error("That folder is outside the import roots.");
  }
  return realRequested;
}

export type ImportTreeFile = { relativePath: string; abs: string; size: number };

/**
 * Walk a resolved root. A symlink is followed only when its real path stays
 * under that same root. Anything else stops the walk.
 */
export async function listImportTree(rootReal: string): Promise<ImportTreeFile[]> {
  const root = await realpath(rootReal);
  const out: ImportTreeFile[] = [];
  const seen = new Set<string>();
  async function walk(dir: string): Promise<void> {
    const realDir = await realpath(dir);
    if (!inside(root, realDir) || seen.has(realDir)) return;
    seen.add(realDir);
    const entries = await readdir(realDir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(realDir, entry.name);
      let real: string;
      try {
        real = await realpath(abs);
      } catch {
        throw new Error("That path leaves the import root.");
      }
      if (!inside(root, real)) throw new Error("That path leaves the import root.");
      const realStat = await lstat(real);
      if (realStat.isDirectory()) {
        await walk(real);
        continue;
      }
      if (!realStat.isFile()) continue;
      const relativePath = safeRelative(path.relative(root, real));
      if (!relativePath) throw new Error("That file path is not allowed.");
      out.push({ relativePath, abs: real, size: realStat.size });
      if (out.length > IMPORT_FILE_CAP) throw new Error("That folder has too many files.");
    }
  }
  await walk(root);
  return out;
}

export async function readImportFile(rootReal: string, abs: string, maxBytes: number): Promise<Buffer> {
  const root = await realpath(rootReal);
  const real = await realpath(abs);
  if (!inside(root, real)) throw new Error("That path leaves the import root.");
  const stat = await lstat(real);
  if (!stat.isFile()) throw new Error("That file path is not allowed.");
  if (stat.size > maxBytes) throw new Error("That drawing is over the vault size limit.");
  return readFile(real);
}
