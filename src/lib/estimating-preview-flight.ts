/**
 * One estimating preview request at a time for a page.
 * A tab or page change aborts the request it replaced. Focus does not refetch.
 */

export type PreviewFlightKey = {
  batchId: number;
  tab: string;
  page: number;
  query: string;
  partFilter: string;
};

export const estimatingPreviewQuery = {
  staleTime: Infinity,
  gcTime: 5 * 60 * 1000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchOnMount: false,
  retry: false,
  retryOnMount: true,
  refetchInterval: false as const,
};

export function previewPageId(key: PreviewFlightKey): string {
  return `${key.batchId}\u0000${key.tab}\u0000${key.page}`;
}

export function previewFlightId(key: PreviewFlightKey): string {
  return `${previewPageId(key)}\u0000${key.query}\u0000${key.partFilter}`;
}

function abortError(): Error {
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

type Flight = {
  page: string;
  controller: AbortController;
  promise: Promise<unknown>;
};

export type PreviewFlight = {
  load<T>(key: PreviewFlightKey, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
  reset(): void;
};

export function createPreviewFlight(): PreviewFlight {
  const flights = new Map<string, Flight>();

  function reset() {
    for (const flight of flights.values()) flight.controller.abort();
    flights.clear();
  }

  function load<T>(key: PreviewFlightKey, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const id = previewFlightId(key);
    const page = previewPageId(key);
    const existing = flights.get(id);
    if (existing) return existing.promise as Promise<T>;
    for (const [flightId, flight] of flights) {
      if (flightId === id) continue;
      flight.controller.abort();
      flights.delete(flightId);
    }
    const controller = new AbortController();
    const slot: { promise?: Promise<T> } = {};
    const promise = (async () => {
      try {
        const value = await run(controller.signal);
        if (controller.signal.aborted) throw abortError();
        return value;
      } finally {
        const current = flights.get(id);
        if (current?.promise === slot.promise) flights.delete(id);
      }
    })();
    slot.promise = promise;
    flights.set(id, { page, controller, promise });
    return promise;
  }

  return { load, reset };
}

/** Shared by the import review screen so a remount does not start a second request. */
export const estimatingPreviewFlight = createPreviewFlight();
