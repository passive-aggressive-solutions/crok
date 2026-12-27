/**
 * In-process fan-out for chat. One CROK server process delivers events to the
 * SSE connections on that same process. A second process would not see them.
 */
import type { LiveEvent } from "./chat-live-core.ts";

type Listener = (event: LiveEvent) => void;

const listeners = new Set<Listener>();

export function subscribeChatLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitChatLive(event: LiveEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      /* one connection must not stop the others */
    }
  }
}

export function chatLiveListenerCount(): number {
  return listeners.size;
}
