/**
 * In-process limit for Ollama. One shared queue per Node process.
 * A second process (crok-worker) has its own queue; both also take a Postgres
 * advisory lock so the 4090 still sees CROK_AI_MAX_CONCURRENT calls in total.
 *
 * Shop calls run before demo calls. One person may leave only a few calls
 * waiting. The database caps in gpu-fairness.ts cover images and other
 * processes. This queue is the chat and embed line inside this process.
 */
import { DEMO_CHAT_QUEUE_MAX, PER_USER_QUEUED_AI, USER_QUEUE_MESSAGE } from "./gpu-fairness.ts";

export class AiBusyError extends Error {
  constructor() {
    super("AI is busy, try again shortly");
    this.name = "AiBusyError";
  }
}

export class AiUserQueueError extends Error {
  constructor() {
    super(USER_QUEUE_MESSAGE);
    this.name = "AiUserQueueError";
  }
}

export type AiRunOpts = {
  userId?: string;
  lane?: "prod" | "demo";
};

export type AiSnapshot = {
  inFlight: number;
  queued: number;
  maxConcurrent: number;
  maxQueue: number;
};

export type AiLimiter = {
  run<T>(fn: (signal: AbortSignal) => Promise<T>, opts?: AiRunOpts): Promise<T>;
  snapshot(): AiSnapshot;
};

/**
 * 180s gateway lock wait + 600s cold load + 120s headroom.
 * One chat stays open through a large model load instead of dying at two minutes.
 */
export const AI_REQUEST_TIMEOUT_MS = 900_000;

export function aiLimitConfig(env: Record<string, string | undefined>): {
  maxConcurrent: number;
  maxQueue: number;
  timeoutMs: number;
  keepAlive: string;
} {
  const n = (raw: string | undefined, fallback: number) => {
    if (raw == null || raw.trim() === "") return fallback;
    const v = Number(raw.trim());
    return Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
  };
  const keep = (env.CROK_AI_KEEP_ALIVE ?? "").trim();
  return {
    maxConcurrent: n(env.CROK_AI_MAX_CONCURRENT, 1),
    maxQueue: n(env.CROK_AI_QUEUE_MAX, 20),
    timeoutMs: n(env.CROK_AI_TIMEOUT_MS, AI_REQUEST_TIMEOUT_MS),
    keepAlive: !keep || keep === "-1" || keep === "0" ? "10m" : keep,
  };
}

type Waiter = {
  fn: (signal: AbortSignal) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  signal: AbortSignal;
  userId: string;
  lane: "prod" | "demo";
};

export function createAiLimiter(opts: { maxConcurrent: number; maxQueue: number; timeoutMs: number }): AiLimiter {
  const maxConcurrent = Math.max(1, Math.floor(opts.maxConcurrent));
  const maxQueue = Math.max(0, Math.floor(opts.maxQueue));
  const timeoutMs = Math.max(1, Math.floor(opts.timeoutMs));
  let inFlight = 0;
  const queue: Waiter[] = [];

  function settle(w: Waiter): void {
    if (w.signal.aborted) {
      w.reject(w.signal.reason ?? new Error("AI request timed out"));
      return;
    }
    inFlight += 1;
    Promise.resolve()
      .then(() => w.fn(w.signal))
      .then(w.resolve, w.reject)
      .finally(() => {
        inFlight -= 1;
        pump();
      });
  }

  function nextWaiter(): Waiter | undefined {
    const prod = queue.findIndex((waiter) => waiter.lane !== "demo");
    const at = prod >= 0 ? prod : queue.findIndex((waiter) => waiter.lane === "demo");
    if (at < 0) return undefined;
    return queue.splice(at, 1)[0];
  }

  function pump(): void {
    while (inFlight < maxConcurrent && queue.length > 0) {
      const next = nextWaiter();
      if (!next) return;
      settle(next);
    }
  }

  return {
    snapshot: () => ({ inFlight, queued: queue.length, maxConcurrent, maxQueue }),
    run<T>(fn: (signal: AbortSignal) => Promise<T>, opts: AiRunOpts = {}): Promise<T> {
      const userId = (opts.userId ?? "").trim();
      const lane = opts.lane === "demo" ? "demo" : "prod";
      const needsQueue = inFlight >= maxConcurrent || queue.length > 0;
      if (needsQueue && userId) {
        const mine = queue.filter((waiter) => waiter.userId === userId).length;
        if (mine >= PER_USER_QUEUED_AI) return Promise.reject(new AiUserQueueError());
      }
      if (needsQueue && lane === "demo") {
        const demoWaiting = queue.filter((waiter) => waiter.lane === "demo").length;
        if (demoWaiting >= DEMO_CHAT_QUEUE_MAX) return Promise.reject(new AiBusyError());
      }
      if (needsQueue && queue.length >= maxQueue) {
        return Promise.reject(new AiBusyError());
      }
      const signal = AbortSignal.timeout(timeoutMs);
      const waiter = (resolve: (value: T) => void, reject: (err: unknown) => void): Waiter => ({
        fn: fn as (signal: AbortSignal) => Promise<unknown>,
        resolve: (value) => resolve(value as T),
        reject,
        signal,
        userId,
        lane,
      });
      if (!needsQueue) {
        return new Promise<T>((resolve, reject) => {
          settle(waiter(resolve, reject));
        });
      }
      return new Promise<T>((resolve, reject) => {
        queue.push(waiter(resolve, reject));
      });
    },
  };
}

let singleton: AiLimiter | null = null;

/** The process-wide limiter. Tests that need a fresh queue call createAiLimiter. */
export function aiLimiter(env: Record<string, string | undefined> = process.env): AiLimiter {
  if (!singleton) {
    const c = aiLimitConfig(env);
    singleton = createAiLimiter(c);
  }
  return singleton;
}

export function aiSnapshot(): AiSnapshot {
  return aiLimiter().snapshot();
}
