/**
 * SIGTERM / SIGINT shutdown for the web server and crok-worker.
 *
 * Nitro's node-server (srvx) catches SIGTERM, calls server.close(), and
 * returns without process.exit. Idle keep-alive sockets from the live
 * /_serverFn poll (about every 8s) hold that close, and pg.Pool leaves idle
 * clients ref'd unless allowExitOnIdle is set, so the event loop never
 * drains. systemd then SIGKILLs the process at TimeoutStopSec.
 *
 * This handler stops new work, drops idle and long-lived sockets, waits for
 * ordinary in-flight work, then exits. A second signal exits immediately.
 * The hard deadline exits even when a socket, pool, or job does not.
 */
import { writeSync } from "node:fs";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

export const DEFAULT_SHUTDOWN_DEADLINE_MS = 10_000;

/**
 * How long shutdown waits for ordinary in-flight requests before it force-closes
 * the remaining connections. A deploy restart is downtime for everyone, so a
 * request that has not finished in this time is cut instead of holding the stop
 * until the 10s deadline (prod 2026-12-10: a fresh process waited 9.5s).
 * Streams (SSE, websockets) are closed right away and do not use this wait.
 */
export const DEFAULT_DRAIN_GRACE_MS = 2_000;

/** Stay under the unit's TimeoutStopSec so the process exits before SIGKILL. */
const DEADLINE_CAP_MS = 55_000;

export function shutdownDeadlineMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CROK_SHUTDOWN_DEADLINE_MS;
  if (raw == null || String(raw).trim() === "") return DEFAULT_SHUTDOWN_DEADLINE_MS;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 1) return DEFAULT_SHUTDOWN_DEADLINE_MS;
  return Math.min(Math.floor(n), DEADLINE_CAP_MS);
}

export type ShutdownHooks = {
  label: string;
  deadlineMs?: number;
  /** Time left for release and resource close before the hard exit. */
  cleanupBudgetMs?: number;
  /** Longest wait for ordinary in-flight work before force-closing connections. */
  drainGraceMs?: number;
  stopAccepting: () => void | Promise<void>;
  closeIdle?: () => void | Promise<void>;
  closeLongLived?: () => void | Promise<void>;
  drain?: () => void | Promise<void>;
  /** False while ordinary in-flight work is still running. */
  drained?: () => boolean;
  force?: () => void;
  releaseInFlight?: () => void | Promise<void>;
  closeResources: () => void | Promise<void>;
  exit?: (code: number) => void;
};

function writeLog(label: string, message: string): void {
  try {
    writeSync(2, `[${label}] shutdown ${message}\n`);
  } catch {
    /* stderr is already closed */
  }
}

function asPromise(value: void | Promise<void>): Promise<void> {
  return Promise.resolve(value).then(() => undefined);
}

/** Start `work` before calling this. A non-positive budget does not wait. */
function race(work: Promise<void>, ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

const installedLabels = new Set<string>();
const ourHandlers = new Set<Function>();

/**
 * srvx registers its own SIGTERM handler while constructing the server, before
 * listen. That handler force-closes every socket after 5s and never exits.
 * Drop it once our handler is in place so the deadline here is the one that runs.
 */
function releaseForeignSignalHandlers(): void {
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    for (const listener of process.listeners(sig)) {
      if (!ourHandlers.has(listener)) process.removeListener(sig, listener);
    }
  }
}

export function installProcessShutdown(hooks: ShutdownHooks): void {
  if (installedLabels.has(hooks.label)) return;
  installedLabels.add(hooks.label);
  let mode: "running" | "stopping" = "running";
  const exit = hooks.exit ?? ((code: number) => process.exit(code));
  const deadline = hooks.deadlineMs ?? shutdownDeadlineMs();
  const cleanupBudget = hooks.cleanupBudgetMs ?? 500;
  const drainGrace = hooks.drainGraceMs ?? Number.POSITIVE_INFINITY;

  const onSignal = (sig: NodeJS.Signals): void => {
    if (mode !== "running") {
      writeLog(hooks.label, `second signal=${sig}; exiting now`);
      exit(0);
      return;
    }
    mode = "stopping";
    void run(sig);
  };

  async function run(sig: NodeJS.Signals): Promise<void> {
    const t0 = Date.now();
    const elapsed = () => Date.now() - t0;
    const killer = setTimeout(() => {
      try {
        hooks.force?.();
      } catch {
        /* the deadline still exits */
      }
      writeLog(hooks.label, `deadline exceeded after ${elapsed()}ms; forcing exit`);
      exit(0);
    }, deadline);
    const budget = () => Math.max(0, deadline - elapsed() - cleanupBudget);
    try {
      writeLog(hooks.label, `phase=signal signal=${sig} elapsed=${elapsed()}ms`);
      writeLog(hooks.label, `phase=stop-accepting elapsed=${elapsed()}ms`);
      await race(asPromise(hooks.stopAccepting()), budget());
      if (hooks.closeIdle) {
        writeLog(hooks.label, `phase=close-idle elapsed=${elapsed()}ms`);
        await race(asPromise(hooks.closeIdle()), budget());
      }
      if (hooks.closeLongLived) {
        writeLog(hooks.label, `phase=close-long elapsed=${elapsed()}ms`);
        await race(asPromise(hooks.closeLongLived()), budget());
      }
      writeLog(hooks.label, `phase=drain elapsed=${elapsed()}ms`);
      // Ordinary in-flight requests get the drain grace (never past the deadline budget).
      const drainStarted = elapsed();
      await race(asPromise(hooks.drain?.() ?? Promise.resolve()), Math.min(budget(), drainGrace));
      if (hooks.drained && !hooks.drained()) {
        writeLog(hooks.label, `phase=force inflight-after=${elapsed() - drainStarted}ms elapsed=${elapsed()}ms`);
        try {
          hooks.force?.();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          writeLog(hooks.label, `phase=force error=${message} elapsed=${elapsed()}ms`);
        }
        if (hooks.releaseInFlight) {
          writeLog(hooks.label, `phase=release elapsed=${elapsed()}ms`);
          await race(asPromise(hooks.releaseInFlight()), Math.max(0, deadline - elapsed() - 200));
        }
      }
      writeLog(hooks.label, `phase=close-resources elapsed=${elapsed()}ms`);
      await race(asPromise(hooks.closeResources()), Math.max(0, deadline - elapsed() - 50));
      clearTimeout(killer);
      writeLog(hooks.label, `phase=exit code=0 elapsed=${elapsed()}ms`);
      exit(0);
    } catch (err) {
      clearTimeout(killer);
      const message = err instanceof Error ? err.message : String(err);
      writeLog(hooks.label, `phase=error elapsed=${elapsed()}ms message=${message}`);
      exit(0);
    }
  }

  ourHandlers.add(onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}

const servers = new Set<http.Server>();
const inflight = new Set<ServerResponse>();
const longSockets = new Set<Duplex>();
let listenPatched = false;

function headerText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map((part) => headerText(part)).join(",");
  return "";
}

function isEventStream(value: string): boolean {
  return value.toLowerCase().includes("text/event-stream");
}

function contentTypeFromArgs(args: unknown[]): string {
  for (const arg of args) {
    if (!arg || typeof arg !== "object" || Array.isArray(arg)) continue;
    const record = arg as Record<string, unknown>;
    const text = headerText(record["content-type"] ?? record["Content-Type"]);
    if (text) return text;
  }
  return "";
}

function markLong(socket: Duplex | null | undefined): void {
  if (socket) longSockets.add(socket);
}

function trackRequest(req: IncomingMessage, res: ServerResponse): void {
  inflight.add(res);
  const drop = () => {
    inflight.delete(res);
  };
  res.on("finish", drop);
  res.on("close", drop);
  const accept = headerText(req.headers.accept);
  const upgrade = headerText(req.headers.upgrade).toLowerCase();
  if (isEventStream(accept) || upgrade === "websocket") markLong(req.socket);
  if (isEventStream(headerText(res.getHeader("content-type")))) markLong(req.socket);
  const writeHead = res.writeHead;
  res.writeHead = function writeHeadTracked(this: ServerResponse, ...args: unknown[]) {
    if (isEventStream(contentTypeFromArgs(args)) || isEventStream(headerText(res.getHeader("content-type")))) {
      markLong(req.socket);
    }
    return writeHead.apply(this, args as never);
  } as typeof res.writeHead;
}

function watchServer(server: http.Server): void {
  if (servers.has(server)) return;
  servers.add(server);
  server.on("close", () => {
    servers.delete(server);
  });
  server.on("request", (req, res) => {
    trackRequest(req, res);
  });
  server.on("upgrade", (_req, socket) => {
    markLong(socket);
    socket.on("close", () => {
      longSockets.delete(socket);
    });
  });
}

function patchListen(): void {
  if (listenPatched) return;
  listenPatched = true;
  const proto = http.Server.prototype;
  const orig = proto.listen;
  proto.listen = function patchedListen(this: http.Server, ...args: unknown[]) {
    watchServer(this);
    releaseForeignSignalHandlers();
    return (orig as (...inner: unknown[]) => http.Server).apply(this, args);
  } as typeof proto.listen;
}

function stopHttpAccepting(): void {
  for (const server of servers) {
    if (server.listening) server.close(() => undefined);
  }
}

function closeIdleSockets(): void {
  for (const server of servers) server.closeIdleConnections();
}

function closeLongLivedSockets(): void {
  for (const socket of longSockets) {
    if (!socket.destroyed) socket.destroy();
  }
  longSockets.clear();
}

function forceHttpConnections(): void {
  closeLongLivedSockets();
  for (const server of servers) server.closeAllConnections();
}

function whenHttpDrained(): Promise<void> {
  if (inflight.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (inflight.size === 0) {
        clearInterval(timer);
        resolve();
      }
    }, 15);
  });
}

export type HttpShutdownOptions = {
  closeResources?: () => void | Promise<void>;
  deadlineMs?: number;
};

/** Patch `http.Server.listen` and exit this process on SIGTERM / SIGINT. */
export function installHttpShutdown(options: HttpShutdownOptions = {}): void {
  patchListen();
  installProcessShutdown({
    label: "crok",
    drainGraceMs: DEFAULT_DRAIN_GRACE_MS,
    deadlineMs: options.deadlineMs,
    cleanupBudgetMs: 500,
    stopAccepting: stopHttpAccepting,
    closeIdle: closeIdleSockets,
    closeLongLived: closeLongLivedSockets,
    drain: whenHttpDrained,
    drained: () => inflight.size === 0,
    force: forceHttpConnections,
    closeResources: () => options.closeResources?.() ?? Promise.resolve(),
  });
}

export type WorkerShutdownOptions = {
  runner: {
    stop: (reason?: string) => Promise<unknown>;
    kill?: (reason?: string) => Promise<unknown>;
  };
  pool: { end: () => Promise<unknown> };
  deadlineMs?: number;
};

/**
 * Stop claiming jobs, finish the ones already running, and release whatever
 * is still locked when the cleanup budget starts so another worker can retry.
 */
export function installWorkerShutdown(options: WorkerShutdownOptions): void {
  let settled = false;
  installProcessShutdown({
    label: "crok-worker",
    deadlineMs: options.deadlineMs,
    cleanupBudgetMs: 2_000,
    stopAccepting: () =>
      options.runner.stop("shutdown").then(
        () => {
          settled = true;
        },
        () => {
          /* the job is still locked; releaseInFlight unlocks it */
        },
      ),
    drain: () => undefined,
    drained: () => settled,
    releaseInFlight: () =>
      Promise.resolve(options.runner.kill?.("shutdown deadline")).then(
        () => undefined,
        () => undefined,
      ),
    closeResources: () =>
      options.pool.end().then(
        () => undefined,
        () => undefined,
      ),
  });
}
