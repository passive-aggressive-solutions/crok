import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createPreviewCache,
  previewBusyStatus,
  previewCacheKey,
} from "./estimating-preview-cache.ts";
import {
  createPreviewFlight,
  estimatingPreviewQuery,
  previewFlightId,
  type PreviewFlightKey,
} from "./estimating-preview-flight.ts";

const pageKey = (page: number, query = ""): PreviewFlightKey => ({
  batchId: 15,
  tab: "Sheets",
  page,
  query,
  partFilter: "priced",
});

describe("estimating preview cache", () => {
  it("runs one parse for concurrent callers and again after invalidation or expiry", async () => {
    let time = 1_000;
    let parses = 0;
    const cache = createPreviewCache<string>({
      now: () => time,
      ttlMs: 1_000,
      max: 2,
      bytes: (value) => value.length,
    });
    const parse = async () => {
      parses += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return "review";
    };
    const key = previewCacheKey("shop", 15, "abc", "map");
    const all = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(() => cache.load({ key, batchKey: "shop:15", parse })));
    assert.deepEqual(all, Array.from({ length: 8 }, () => "review"));
    assert.equal(parses, 1);
    assert.equal(cache.builds(), 1);
    assert.equal(await cache.load({ key, batchKey: "shop:15", parse }), "review");
    assert.equal(parses, 1);

    cache.invalidate("shop:15");
    assert.equal(cache.peek(key), undefined);
    assert.equal(await cache.load({ key, batchKey: "shop:15", parse }), "review");
    assert.equal(parses, 2);

    time += 1_001;
    assert.equal(cache.peek(key), undefined);
    assert.equal(await cache.load({ key, batchKey: "shop:15", parse }), "review");
    assert.equal(parses, 3);
  });

  it("refuses a second build instead of queueing it", async () => {
    const cache = createPreviewCache<string>({ bytes: () => 1 });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let parses = 0;
    const first = cache.load({
      key: "a",
      batchKey: "shop:1",
      parse: async () => {
        parses += 1;
        await gate;
        return "one";
      },
    });
    await assert.rejects(
      cache.load({
        key: "b",
        batchKey: "shop:2",
        parse: async () => {
          parses += 1;
          return "two";
        },
      }),
      /Another workbook is being read/,
    );
    await assert.rejects(
      cache.load({
        key: "a2",
        batchKey: "shop:1",
        parse: async () => {
          parses += 1;
          return "other";
        },
      }),
      /Another workbook is being read/,
    );
    assert.equal(parses, 1);
    release?.();
    assert.equal(await first, "one");
    assert.equal(await cache.load({ key: "b", batchKey: "shop:2", parse: async () => "two" }), "two");
  });

  it("keeps two reviews and drops one that is over the memory guard", async () => {
    const cache = createPreviewCache<string>({ max: 2, byteGuard: 4, bytes: (value) => value.length });
    await cache.load({ key: "a", batchKey: "a", parse: async () => "aa" });
    await cache.load({ key: "b", batchKey: "b", parse: async () => "bb" });
    await cache.load({ key: "c", batchKey: "c", parse: async () => "cc" });
    assert.equal(cache.peek("a"), undefined);
    assert.equal(cache.peek("c"), "cc");
    await cache.load({ key: "big", batchKey: "big", parse: async () => "12345" });
    assert.equal(cache.peek("big"), undefined);
    assert.equal(previewBusyStatus().status, 429);
    assert.equal(previewBusyStatus().retryAfter, "2");
  });
});

describe("estimating preview client flight", () => {
  it("shares one request per page and aborts the page it replaces", async () => {
    const flight = createPreviewFlight();
    let calls = 0;
    const load = (page: number) =>
      flight.load(pageKey(page), async (signal) => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (signal.aborted) throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
        return page;
      });
    const same = await Promise.all([load(0), load(0), load(0), load(0), load(0)]);
    assert.deepEqual(same, [0, 0, 0, 0, 0]);
    assert.equal(calls, 1);

    let aborted = false;
    const replaced = flight.load(pageKey(0, "pump"), async (signal) => {
      calls += 1;
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (signal.aborted) throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
      return "stale";
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const next = await flight.load(pageKey(1), async () => "fresh");
    assert.equal(next, "fresh");
    assert.equal(aborted, true);
    await assert.rejects(replaced, /aborted/);
    assert.equal(previewFlightId(pageKey(0)), previewFlightId(pageKey(0)));
    assert.notEqual(previewFlightId(pageKey(0)), previewFlightId(pageKey(1)));
  });

  it("does not refetch on focus, reconnect, or a timer, and the desk no longer drops its own cache", () => {
    assert.equal(estimatingPreviewQuery.staleTime, Infinity);
    assert.ok(estimatingPreviewQuery.gcTime > 0);
    assert.equal(estimatingPreviewQuery.refetchOnWindowFocus, false);
    assert.equal(estimatingPreviewQuery.refetchOnReconnect, false);
    assert.equal(estimatingPreviewQuery.refetchOnMount, false);
    assert.equal(estimatingPreviewQuery.retry, false);
    assert.equal(estimatingPreviewQuery.refetchInterval, false);
    const desk = readFileSync(new URL("../components/estimating-workbook-desk.tsx", import.meta.url), "utf8");
    const handler = readFileSync(new URL("./estimating-workbook.ts", import.meta.url), "utf8");
    assert.match(desk, /estimatingPreviewFlight\.load/);
    assert.match(desk, /estimatingPreviewQuery/);
    assert.doesNotMatch(desk, /gcTime:\s*0/);
    assert.doesNotMatch(desk, /removeQueries/);
    assert.match(handler, /setResponseStatus\(busy\.status\)/);
    assert.match(handler, /Retry-After/);
    assert.match(handler, /commitMajorStep/);
  });
});
