/**
 * App registration for the chat pause. The worker does not import this file.
 * It registers its own reader in scripts/job-tasks.mjs with the pool it already has.
 */
import { getSql } from "./db.ts";
import { labGpuPauseFor } from "./lab-gpu-core.ts";
import { setLabGpuReader } from "./ollama.ts";

function missingLabTable(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /does not exist|undefined_table|undefined_column/i.test(message);
}

/** Read lab_gpu_mode before a chat or vision call. A missing table stays off. */
export function armLabGpuPause(): void {
  setLabGpuReader(async () => {
    if (!process.env.DATABASE_URL?.trim()) return null;
    try {
      const sql = await getSql();
      return labGpuPauseFor((text, params) => sql.query(text, params ?? []), "chat");
    } catch (err) {
      if (missingLabTable(err)) return null;
      throw err;
    }
  });
}
