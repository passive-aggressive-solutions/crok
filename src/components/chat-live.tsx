import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { LIVE_BACKOFF_START_MS, nextLiveBackoff, type LiveFrame } from "@/lib/chat-live-core";
import { publishChatFrame, setChatLiveOn, subscribeChatLiveFlag } from "@/lib/chat-live-client";

export function useChatLiveOn(): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => subscribeChatLiveFlag(setLive), []);
  return live;
}

/** Opens the signed-in event stream and refreshes the open chat queries. */
export function ChatLive() {
  const qc = useQueryClient();
  useEffect(() => {
    let source: EventSource | null = null;
    let timer = 0;
    let delay = LIVE_BACKOFF_START_MS;
    let stopped = false;

    function apply(frame: LiveFrame) {
      publishChatFrame(frame);
      if (frame.kind === "presence") {
        void qc.invalidateQueries({ queryKey: ["chat-people"] });
        return;
      }
      if (frame.kind === "signal") return;
      void qc.invalidateQueries({ queryKey: ["chat-channels"] });
      void qc.invalidateQueries({ queryKey: ["chat-threads"] });
      if (frame.channelId) void qc.invalidateQueries({ queryKey: ["chat-topics", frame.channelId] });
      if (frame.topicId) void qc.invalidateQueries({ queryKey: ["chat-topic-messages", frame.topicId] });
      if (frame.conversationId) void qc.invalidateQueries({ queryKey: ["chat-msgs", frame.conversationId] });
      if (frame.notify && typeof Notification !== "undefined" && Notification.permission === "granted") {
        const quiet = !document.hidden && frame.notify !== "call";
        if (!quiet) {
          const title = frame.notify === "call" ? "CROK · Incoming call" : frame.notify === "mention" ? "CROK · You were mentioned" : "CROK · New message";
          const body = frame.preview || (frame.notify === "call" ? "Incoming call" : "New message");
          try {
            new Notification(title, { body });
          } catch {
            /* the browser refused the banner */
          }
        }
      }
    }

    function connect() {
      if (stopped) return;
      source = new EventSource("/api/chat-live", { withCredentials: true });
      source.onopen = () => {
        delay = LIVE_BACKOFF_START_MS;
        setChatLiveOn(true);
      };
      source.onmessage = (event) => {
        try {
          apply(JSON.parse(event.data) as LiveFrame);
        } catch {
          /* ignore a bad frame */
        }
      };
      source.onerror = () => {
        setChatLiveOn(false);
        source?.close();
        source = null;
        if (stopped) return;
        timer = window.setTimeout(connect, delay);
        delay = nextLiveBackoff(delay);
      };
    }

    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      source?.close();
      setChatLiveOn(false);
    };
  }, [qc]);
  return null;
}
