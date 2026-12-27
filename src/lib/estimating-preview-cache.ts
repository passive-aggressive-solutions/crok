/**
 * One parsed estimating review per batch.
 * Concurrent callers share the in-flight build. A second build is not queued.
 */

export const PREVIEW_CACHE_MAX = 2;
export const PREVIEW_CACHE_TTL_MS = 5 * 60 * 1000;
/** Retained reviews above this are not kept. The request still returns. */
export const PREVIEW_CACHE_BYTE_GUARD = 48 * 1024 * 1024;
export const PREVIEW_RETRY_AFTER_SEC = 2;

export class EstimatingPreviewBusy extends Error {
  readonly retryAfterSec = PREVIEW_RETRY_AFTER_SEC;
  constructor() {
    super("Another workbook is being read. Try again in a moment.");
    this.name = "EstimatingPreviewBusy";
  }
}

export function isEstimatingPreviewBusy(err: unknown): err is EstimatingPreviewBusy {
  return err instanceof Error && err.name === "EstimatingPreviewBusy";
}

export function previewBusyStatus(): { status: 429; retryAfter: string } {
  return { status: 429, retryAfter: String(PREVIEW_RETRY_AFTER_SEC) };
}

export function previewBatchKey(shopId: string, batchId: number): string {
  return `${shopId}:${batchId}`;
}

export function previewCacheKey(shopId: string, batchId: number, contentHash: string, mappingHash: string): string {
  return `${shopId}:${batchId}:${contentHash}:${mappingHash}`;
}

type Entry<T> = {
  key: string;
  batchKey: string;
  value: T;
  bytes: number;
  at: number;
};

type Flight<T> = {
  key: string;
  generation: number;
  promise: Promise<T>;
};

export type PreviewCache<T> = {
  peek(key: string): T | undefined;
  load(input: { key: string; batchKey: string; parse: () => Promise<T>; bytes?: (value: T) => number }): Promise<T>;
  invalidate(batchKey: string): void;
  builds(): number;
  reset(): void;
  size(): number;
};

export function createPreviewCache<T>(options?: {
  max?: number;
  ttlMs?: number;
  byteGuard?: number;
  now?: () => number;
  bytes?: (value: T) => number;
}): PreviewCache<T> {
  const max = options?.max ?? PREVIEW_CACHE_MAX;
  const ttlMs = options?.ttlMs ?? PREVIEW_CACHE_TTL_MS;
  const byteGuard = options?.byteGuard ?? PREVIEW_CACHE_BYTE_GUARD;
  const now = options?.now ?? Date.now;
  const measure = options?.bytes ?? (() => 1);
  const entries = new Map<string, Entry<T>>();
  const flights = new Map<string, Flight<T>>();
  const generation = new Map<string, number>();
  let builds = 0;

  function dropOldest() {
    const first = entries.keys().next().value;
    if (first != null) entries.delete(first);
  }

  function totalBytes(): number {
    let n = 0;
    for (const entry of entries.values()) n += entry.bytes;
    return n;
  }

  function remember(key: string, batchKey: string, value: T, bytes: number, gen: number) {
    if ((generation.get(batchKey) ?? 0) !== gen) return;
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > byteGuard) return;
    if (entries.has(key)) entries.delete(key);
    entries.set(key, { key, batchKey, value, bytes, at: now() });
    while (entries.size > max) dropOldest();
    while (entries.size > 1 && totalBytes() > byteGuard) dropOldest();
  }

  function peek(key: string): T | undefined {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (now() - entry.at > ttlMs) {
      entries.delete(key);
      return undefined;
    }
    entries.delete(key);
    entries.set(key, entry);
    return entry.value;
  }

  function invalidate(batchKey: string) {
    generation.set(batchKey, (generation.get(batchKey) ?? 0) + 1);
    for (const [key, entry] of entries) {
      if (entry.batchKey === batchKey) entries.delete(key);
    }
  }

  async function load(input: {
    key: string;
    batchKey: string;
    parse: () => Promise<T>;
    bytes?: (value: T) => number;
  }): Promise<T> {
    const hit = peek(input.key);
    if (hit !== undefined) return hit;
    const flight = flights.get(input.batchKey);
    if (flight) {
      if (flight.key === input.key) return flight.promise;
      throw new EstimatingPreviewBusy();
    }
    if (flights.size >= 1) throw new EstimatingPreviewBusy();
    const gen = generation.get(input.batchKey) ?? 0;
    builds += 1;
    const slot: { promise?: Promise<T> } = {};
    const promise = (async () => {
      try {
        const value = await input.parse();
        const size = input.bytes ?? measure;
        remember(input.key, input.batchKey, value, Math.round(size(value)), gen);
        return value;
      } finally {
        const current = flights.get(input.batchKey);
        if (current?.promise === slot.promise) flights.delete(input.batchKey);
      }
    })();
    slot.promise = promise;
    flights.set(input.batchKey, { key: input.key, generation: gen, promise });
    return promise;
  }

  return {
    peek,
    load,
    invalidate,
    builds: () => builds,
    reset() {
      entries.clear();
      flights.clear();
      generation.clear();
      builds = 0;
    },
    size: () => entries.size,
  };
}
