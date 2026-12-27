import { useEffect, useState } from "react";
import { parseSseBuffer, type LiveBoard } from "@/lib/pipeline-live-core";

export type LivePhase = "connecting" | "live" | "reconnecting" | "denied" | "signin";

/**
 * The Live pipeline stream (/api/pipeline-live), held open. A dropped stream reconnects
 * with backoff. Used by Timeline and Runners; a preview board skips the network.
 */
export function usePipelineLive(
  preview?: LiveBoard,
  options: { off?: boolean } = {},
): { board: LiveBoard | null; phase: LivePhase } {
  const off = options.off === true;
  const [board, setBoard] = useState<LiveBoard | null>(preview ?? null);
  const [phase, setPhase] = useState<LivePhase>(preview ? "live" : "connecting");

  useEffect(() => {
    // Off: a parent already holds the stream and hands its board down.
    if (preview || off) return;
    let stopped = false;
    let delay = 1000;
    const ac = new AbortController();
    const run = async () => {
      while (!stopped) {
        try {
          const res = await fetch("/api/pipeline-live", {
            headers: { accept: "text/event-stream" },
            credentials: "same-origin",
            signal: ac.signal,
          });
          if (res.status === 401) {
            setPhase("signin");
            return;
          }
          if (res.status === 403) {
            setPhase("denied");
            return;
          }
          if (!res.ok || !res.body) throw new Error("stream");
          setPhase("live");
          delay = 1000;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          while (!stopped) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buf += decoder.decode(chunk.value, { stream: true });
            const parsed = parseSseBuffer(buf);
            buf = parsed.rest;
            for (const frame of parsed.frames) {
              if (frame.event !== "snapshot" && frame.event !== "board") continue;
              setBoard(JSON.parse(frame.data) as LiveBoard);
            }
          }
        } catch {
          if (stopped || ac.signal.aborted) return;
        }
        if (stopped) return;
        setPhase("reconnecting");
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    };
    void run();
    return () => {
      stopped = true;
      ac.abort();
    };
  }, [preview, off]);

  return { board, phase };
}
