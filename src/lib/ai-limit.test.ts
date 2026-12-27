import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AiBusyError, AiUserQueueError, aiLimitConfig, createAiLimiter } from "./ai-limit.ts";

describe("ai limit config", () => {
  it("defaults to one in flight, a queue of 20, and a 10m keep_alive", () => {
    const c = aiLimitConfig({});
    assert.equal(c.maxConcurrent, 1);
    assert.equal(c.maxQueue, 20);
    assert.equal(c.timeoutMs, 900_000);
    assert.equal(c.keepAlive, "10m");
  });
  it("never honors a forever keep_alive", () => {
    assert.equal(aiLimitConfig({ CROK_AI_KEEP_ALIVE: "-1" }).keepAlive, "10m");
    assert.equal(aiLimitConfig({ CROK_AI_KEEP_ALIVE: "0" }).keepAlive, "10m");
    assert.equal(aiLimitConfig({ CROK_AI_KEEP_ALIVE: "30m" }).keepAlive, "30m");
  });
  it("reads the concurrency and queue caps", () => {
    const c = aiLimitConfig({ CROK_AI_MAX_CONCURRENT: "2", CROK_AI_QUEUE_MAX: "4", CROK_AI_TIMEOUT_MS: "5000" });
    assert.equal(c.maxConcurrent, 2);
    assert.equal(c.maxQueue, 4);
    assert.equal(c.timeoutMs, 5000);
  });
});

describe("ai limiter", () => {
  it("rejects with the busy message when the queue is full", async () => {
    const lim = createAiLimiter({ maxConcurrent: 1, maxQueue: 1, timeoutMs: 5_000 });
    let release!: () => void;
    const held = lim.run(() => new Promise<void>((resolve) => { release = resolve; }));
    const waiting = lim.run(async () => "later");
    await assert.rejects(lim.run(async () => "no"), (err: unknown) => {
      assert.ok(err instanceof AiBusyError);
      assert.equal(err.message, "AI is busy, try again shortly");
      return true;
    });
    assert.equal(lim.snapshot().inFlight, 1);
    assert.equal(lim.snapshot().queued, 1);
    release();
    await held;
    assert.equal(await waiting, "later");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(lim.snapshot().inFlight, 0);
    assert.equal(lim.snapshot().queued, 0);
  });

  it("stops one person at two waiting calls and still takes the next person", async () => {
    const lim = createAiLimiter({ maxConcurrent: 1, maxQueue: 10, timeoutMs: 5_000 });
    let release!: () => void;
    const held = lim.run(() => new Promise<void>((resolve) => { release = resolve; }));
    const first = lim.run(async () => "first", { userId: "ada" });
    const second = lim.run(async () => "second", { userId: "ada" });
    await assert.rejects(lim.run(async () => "third", { userId: "ada" }), (err: unknown) => {
      assert.ok(err instanceof AiUserQueueError);
      assert.match(err.message, /already have AI work waiting/);
      return true;
    });
    const other = lim.run(async () => "other", { userId: "ben" });
    assert.equal(lim.snapshot().queued, 3);
    release();
    await held;
    assert.equal(await first, "first");
    assert.equal(await second, "second");
    assert.equal(await other, "other");
  });

  it("runs a waiting shop call before a demo call", async () => {
    const lim = createAiLimiter({ maxConcurrent: 1, maxQueue: 5, timeoutMs: 5_000 });
    let release!: () => void;
    const held = lim.run(() => new Promise<void>((resolve) => { release = resolve; }));
    const order: string[] = [];
    const demo = lim.run(async () => { order.push("demo"); }, { lane: "demo", userId: "demo-user" });
    const shop = lim.run(async () => { order.push("shop"); }, { lane: "prod", userId: "shop-user" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await held;
    await shop;
    await demo;
    assert.deepEqual(order, ["shop", "demo"]);
  });

  it("keeps at most two demo calls waiting so a shop call can still queue", async () => {
    const lim = createAiLimiter({ maxConcurrent: 1, maxQueue: 10, timeoutMs: 5_000 });
    let release!: () => void;
    const held = lim.run(() => new Promise<void>((resolve) => { release = resolve; }));
    const demoA = lim.run(async () => "a", { lane: "demo", userId: "demo-a" });
    const demoB = lim.run(async () => "b", { lane: "demo", userId: "demo-b" });
    await assert.rejects(lim.run(async () => "c", { lane: "demo", userId: "demo-c" }), (err: unknown) => {
      assert.ok(err instanceof AiBusyError);
      return true;
    });
    const shop = lim.run(async () => "shop", { userId: "shop-user" });
    assert.equal(lim.snapshot().queued, 3);
    release();
    await held;
    await demoA;
    await demoB;
    assert.equal(await shop, "shop");
  });
});
