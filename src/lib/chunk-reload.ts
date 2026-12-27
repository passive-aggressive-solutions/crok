/**
 * A stale deploy leaves the browser holding chunk URLs that 404 or come back
 * as HTML. That is the only reason to reload. An office sign-in ticket failure
 * is an application error and must not be treated as one.
 *
 * The reload guard is the build id (git SHA when the package stamped one).
 * Each build gets one automatic reload. A successful route load clears it, so
 * the next deploy can reload again. A second failure for the same build is
 * shown to the person, with a Reload button, instead of being swallowed.
 */
import { BUILD_INFO } from "./build-info.generated.ts";

const CHUNK_LOAD =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading chunk \S+ failed|Loading CSS chunk|MIME type of ["']text\/html["']|Failed to load module script/i;

export const CHUNK_RELOAD_KEY = "crok-chunk-reload";

/** Shown when this build already auto-reloaded and the chunk is still missing. */
export const CHUNK_STALE_MESSAGE =
  "CROK updated while this tab was open, and this page is still missing a file. Reload to open the current version.";

/** Lazy imports and the office script must not wait forever. */
export const LAZY_LOAD_TIMEOUT_MS = 20_000;

export function isChunkLoadError(err: unknown): boolean {
  if (err == null) return false;
  const name = err instanceof Error ? err.name : "";
  if (name === "ChunkLoadError") return true;
  const message =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === "string"
        ? err
        : typeof err === "object" && err !== null && "message" in err
          ? String((err as { message?: unknown }).message ?? "")
          : "";
  if (!message) return false;
  if (/sign-in ticket unavailable|OfficeTicketError|Office autosave is not configured/i.test(message)) return false;
  return CHUNK_LOAD.test(message);
}

/** Chunk failures and timed-out loaders get a Reload button instead of a dead spinner. */
export function needsManualReload(err: unknown): boolean {
  if (isChunkLoadError(err)) return true;
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return /timed out/i.test(message);
}

/**
 * Identity of the code this tab is running.
 * A stamped git SHA wins. Dev stays "dev" so HMR does not reload the page.
 * A production bundle with no stamp uses this module's URL, which carries the chunk hash.
 */
export function resolveBuildId(input: { sha?: string; dev?: boolean; moduleUrl?: string }): string {
  const sha = (input.sha ?? "").trim().toLowerCase();
  if (/^[0-9a-f]{7,40}$/.test(sha)) return sha;
  if (input.dev) return "dev";
  const url = (input.moduleUrl ?? "").trim();
  return url || "unknown";
}

export function currentBuildId(): string {
  let dev = false;
  try {
    // Vite's dev flag is not a CROK setting. Read it off the meta object so the
    // config registry does not have to list it.
    const env = (import.meta as { env?: { DEV?: boolean } }).env;
    dev = env?.DEV === true;
  } catch {
    dev = true;
  }
  let moduleUrl = "";
  try {
    moduleUrl = import.meta.url;
  } catch {
    moduleUrl = "";
  }
  return resolveBuildId({ sha: BUILD_INFO.sha, dev, moduleUrl });
}

/** One automatic reload per build id. A leftover "1" from the old flag does not count. */
export function shouldReloadForChunk(stored: string | null, buildId: string): boolean {
  if (!buildId) return stored == null || stored === "";
  return stored !== buildId;
}

type StorageRead = { getItem(key: string): string | null };
type StorageWrite = { setItem(key: string, value: string): void };
type StorageClear = { removeItem(key: string): void };

export function readChunkReload(storage: StorageRead): string | null {
  return storage.getItem(CHUNK_RELOAD_KEY);
}

export function rememberChunkReload(storage: StorageWrite, buildId: string): void {
  storage.setItem(CHUNK_RELOAD_KEY, buildId);
}

export function clearChunkReload(storage: StorageClear): void {
  storage.removeItem(CHUNK_RELOAD_KEY);
}

export type ChunkPreloadAction = {
  /** Call preventDefault only when this tab is about to reload. */
  preventDefault: boolean;
  reload: boolean;
  remember: string | null;
};

/**
 * Decide what a vite:preloadError should do.
 * Storage failure does not reload and does not swallow the error: the route
 * must be able to show the Reload message instead of hanging.
 */
export function handleChunkPreloadError(input: {
  payload: unknown;
  stored: string | null;
  buildId: string;
  storageFailed?: boolean;
}): ChunkPreloadAction {
  const stay: ChunkPreloadAction = { preventDefault: false, reload: false, remember: null };
  if (!isChunkLoadError(input.payload)) return stay;
  if (input.storageFailed) return stay;
  if (!shouldReloadForChunk(input.stored, input.buildId)) return stay;
  return { preventDefault: true, reload: true, remember: input.buildId };
}

/** Reject when `work` does not settle. A hung dynamic import becomes an error the UI can show. */
export function loadWithTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out`));
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}
