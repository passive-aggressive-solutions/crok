/**
 * One advisory-lock slot per allowed Ollama call, shared by the app and crok-worker.
 * The lock is held for the whole request so two processes cannot both run a model.
 * No DATABASE_URL (preview, tests): the in-process limiter is the only gate.
 */
import { databaseUrlForClient, pgClientOptions } from "../../scripts/db-ca.mjs";

const KEY_BASE = 871_140;

type Pool = {
  connect: () => Promise<{
    query: (text: string, params?: unknown[]) => Promise<{ rows: { ok?: boolean }[] }>;
    release: () => void;
  }>;
  on: (ev: string, fn: (err: Error) => void) => void;
  end: () => Promise<void>;
};

let pool: Pool | null = null;

/** End the advisory-lock pool on process shutdown. */
export async function closeAiLockPool(): Promise<void> {
  const current = pool;
  pool = null;
  if (!current) return;
  await current.end().catch(() => undefined);
}

async function lockPool(): Promise<Pool | null> {
  const url = databaseUrlForClient(process.env);
  if (!url) return null;
  if (pool) return pool;
  const pg = (await import("pg")).default;
  const next = new pg.Pool(pgClientOptions(url, { max: 2, allowExitOnIdle: true })) as unknown as Pool;
  next.on("error", (err) => console.error("[ai] lock pool error:", err.message));
  pool = next;
  return pool;
}

/** Release function. Empty when there is no database to lock against. */
export async function acquireAiSlot(slots: number, signal: AbortSignal): Promise<() => Promise<void>> {
  let p: Pool | null;
  try {
    p = await lockPool();
  } catch (err) {
    console.error("[ai] lock pool unavailable:", err instanceof Error ? err.message : err);
    return async () => {};
  }
  if (!p) return async () => {};
  const client = await p.connect();
  const n = Math.max(1, Math.floor(slots));
  try {
    while (!signal.aborted) {
      for (let i = 0; i < n; i += 1) {
        const r = await client.query("select pg_try_advisory_lock($1) as ok", [KEY_BASE + i]);
        if (r.rows[0]?.ok) {
          const key = KEY_BASE + i;
          let released = false;
          return async () => {
            if (released) return;
            released = true;
            try {
              await client.query("select pg_advisory_unlock($1)", [key]);
            } catch {
              /* connection already gone; the lock dies with it */
            }
            client.release();
          };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  } catch (err) {
    client.release();
    console.error("[ai] advisory lock failed:", err instanceof Error ? err.message : err);
    return async () => {};
  }
  client.release();
  throw new Error("AI is busy, try again shortly");
}
