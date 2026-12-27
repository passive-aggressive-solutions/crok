/**
 * In-process fan-out for the Live pipeline. One CROK server process delivers
 * boards to the SSE connections on that same process.
 */
import type { LiveBoard } from "./pipeline-live-core.ts";
import type { RunnerBoard, RunnerFeed } from "./pipeline-runners.ts";

let runnerBoard: RunnerBoard | null = null;
let runnerFeed: RunnerFeed | null = null;
let runnerFeedTs = 0;

/** Latest signed runner snapshot pushed from the Forgejo container. In memory only. */
export function currentRunnerFeed(): RunnerFeed | null {
  return runnerFeed;
}

/** Unix seconds of the newest accepted snapshot. 0 until one arrives. */
export function currentRunnerFeedTs(): number {
  return runnerFeedTs;
}

export function setRunnerFeed(feed: RunnerFeed | null, ts = 0): void {
  runnerFeed = feed;
  runnerFeedTs = feed ? ts : 0;
}

/** Last runner board the Live poll read. In memory only; null until the first read. */
export function currentRunnerBoard(): RunnerBoard | null {
  return runnerBoard;
}

export function setRunnerBoard(board: RunnerBoard | null): void {
  runnerBoard = board;
}

type Listener = (board: LiveBoard) => void;

const listeners = new Set<Listener>();

export function subscribePipelineLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitPipelineLive(board: LiveBoard): void {
  for (const listener of listeners) {
    try {
      listener(board);
    } catch {
      /* one connection must not stop the others */
    }
  }
}

export function pipelineLiveListenerCount(): number {
  return listeners.size;
}
