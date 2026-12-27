/**
 * Browser side of the chat stream. The desk polls only while this is down.
 */
import { nextLiveBackoff, pollInterval, LIVE_BACKOFF_START_MS, type LiveFrame } from "./chat-live-core.ts";

type Signal = { id: number; conversationId: number; fromUser: string; payload: string };

let connected = false;
const flags = new Set<(live: boolean) => void>();
const signals = new Set<(signal: Signal) => void>();
const frames = new Set<(frame: LiveFrame) => void>();

export function chatLiveOn(): boolean {
  return connected;
}

export function subscribeChatLiveFlag(listener: (live: boolean) => void): () => void {
  flags.add(listener);
  listener(connected);
  return () => flags.delete(listener);
}

export function onChatSignal(listener: (signal: Signal) => void): () => void {
  signals.add(listener);
  return () => signals.delete(listener);
}

export function onChatFrame(listener: (frame: LiveFrame) => void): () => void {
  frames.add(listener);
  return () => frames.delete(listener);
}

export function setChatLiveOn(live: boolean): void {
  connected = live;
  for (const listener of flags) listener(live);
}

export function publishChatFrame(frame: LiveFrame): void {
  for (const listener of frames) listener(frame);
  if (frame.signal) {
    for (const listener of signals) listener(frame.signal);
  }
}

export function chatPollInterval(baseMs: number): number | false {
  return pollInterval(connected, baseMs);
}

export { nextLiveBackoff, LIVE_BACKOFF_START_MS };
