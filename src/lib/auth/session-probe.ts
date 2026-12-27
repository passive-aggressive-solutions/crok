/**
 * get-session answers. A 429, a 5xx, or a dropped connection is "unknown":
 * the visitor might still be signed in. Only 401, or a 2xx with no user, is
 * an explicit signed-out answer. Callers must not open /login on "unknown".
 */

export const GET_SESSION_ATTEMPTS = 4;

export type SessionErrorKind = "none" | "unauthenticated" | "unknown";

export function isGetSessionUrl(url: string): boolean {
  const path = url.split("?")[0] ?? url;
  return /\/get-session\/?$/.test(path);
}

/** 2xx is a real answer (session or empty). 401 is signed out. Everything else is unknown. */
export function sessionHttpKind(status: number): "ok" | "unauthenticated" | "unknown" {
  if (status === 401) return "unauthenticated";
  if (status >= 200 && status < 300) return "ok";
  return "unknown";
}

/** Classify the error object Better Auth stores when get-session fails. */
export function classifySessionError(error: unknown): SessionErrorKind {
  if (error == null) return "none";
  if (typeof error !== "object") return "unknown";
  const status = (error as { status?: unknown }).status;
  if (typeof status !== "number" || !Number.isFinite(status)) return "unknown";
  if (status === 401) return "unauthenticated";
  return "unknown";
}

/**
 * Backoff plus jitter, and at least the server's Retry-After when it sent one.
 * `randomUnit` is 0..1. The wait never exceeds 15 seconds.
 */
export function sessionRetryDelayMs(attempt: number, retryAfterSeconds: number | null, randomUnit: number): number {
  const clamped = Number.isFinite(randomUnit) ? Math.min(1, Math.max(0, randomUnit)) : 0;
  const backoff = Math.min(8_000, 200 * 2 ** Math.max(0, attempt));
  const jitter = Math.floor(clamped * 250);
  let header = 0;
  if (retryAfterSeconds != null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    header = Math.min(15_000, retryAfterSeconds * 1000);
  }
  return Math.min(15_000, Math.max(backoff + jitter, header));
}

type FetchFn = typeof fetch;

type Snap = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
};

export type SessionFetchDeps = {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  attempts?: number;
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function retryAfterSeconds(headers: Headers): number | null {
  const raw = headers.get("x-retry-after") ?? headers.get("retry-after");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

async function readSnap(res: Response): Promise<Snap> {
  return {
    status: res.status,
    statusText: res.statusText,
    headers: [...res.headers.entries()],
    body: await res.arrayBuffer(),
  };
}

function fromSnap(snap: Snap): Response {
  return new Response(snap.body.slice(0), {
    status: snap.status,
    statusText: snap.statusText,
    headers: snap.headers,
  });
}

/**
 * Fetch wrapper for the auth client. Concurrent get-session calls share one
 * request. 429, 5xx, and network errors are retried with backoff and jitter.
 * Other auth paths (sign-in, sign-up, password reset) are not retried or shared.
 */
export function createGetSessionFetch(base: FetchFn, deps: SessionFetchDeps = {}): FetchFn {
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const random = deps.random ?? Math.random;
  const attempts = deps.attempts ?? GET_SESSION_ATTEMPTS;
  const flights = new Map<string, Promise<Snap>>();

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (!isGetSessionUrl(url)) return base(input, init);
    const key = `${method} ${url.split("?")[0]}`;
    let flight = flights.get(key);
    if (!flight) {
      flight = loadSession(base, input, init, attempts, sleep, random).finally(() => {
        if (flights.get(key) === flight) flights.delete(key);
      });
      flights.set(key, flight);
    }
    return fromSnap(await flight);
  };
}

async function loadSession(
  base: FetchFn,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  attempts: number,
  sleep: (ms: number) => Promise<void>,
  random: () => number,
): Promise<Snap> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const next: RequestInit = { ...(init ?? {}) };
      // One caller's abort must not cancel the shared read.
      delete next.signal;
      const res = await base(input, next);
      if (sessionHttpKind(res.status) !== "unknown" || attempt === attempts - 1) return readSnap(res);
      await sleep(sessionRetryDelayMs(attempt, retryAfterSeconds(res.headers), random()));
    } catch (err) {
      lastError = err;
      if (attempt === attempts - 1) throw err;
      await sleep(sessionRetryDelayMs(attempt, null, random()));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("get-session failed");
}
