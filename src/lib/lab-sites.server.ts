/** Server-only side of the hidden sample-sites page: who the signed-in user is, and the bundled site files. */
import { getSql } from "@/lib/db";
import { labKeyFromBundlePath, type LabFiles } from "@/lib/lab-sites-core";

/** The signed-in user's email, read from the database for the session's user id. Never taken from the request. */
export async function labEmailForUser(userId: string): Promise<string | null> {
  const sql = await getSql();
  const rows = await sql.query<{ email: string | null }>(`select email from "user" where id = $1 limit 1`, [userId]);
  return rows[0]?.email ?? null;
}

/**
 * The sites, inlined into the server build by Vite (the same way migrations are), so there is no public
 * folder and no runtime file read. Keys look like "sample/index.html". The v2 photos are base64 text files
 * ("concept/img/hero-1280.webp.b64"), keyed without the .b64 suffix and decoded when served.
 */
export function labFiles(): LabFiles {
  const raw = import.meta.glob("/lab-sites/{sample,preview,concept}/**/*", { query: "?raw", import: "default" }) as Record<
    string,
    () => Promise<string>
  >;
  const out: LabFiles = {};
  for (const [path, load] of Object.entries(raw)) out[labKeyFromBundlePath(path)] = load;
  return out;
}
