import { useEffect } from "react";
import { startRunnerRefreshLoop } from "@/lib/pipeline-runner-refresh";

/**
 * Ask the server to refresh the runner board while this Live or Runners page is visible.
 * The server shares one Forgejo read between tabs (cache and single-flight); the new runner
 * board reaches the page over the Live stream. The timer lives in startRunnerRefreshLoop:
 * one per mounted page, paused while the tab is hidden, cleared on unmount.
 * The webhook-driven Live stream is separate and always stays open.
 */
export function useRunnerRefresh(everySeconds: number | undefined, enabled: boolean): void {
  const seconds = everySeconds && everySeconds >= 15 ? everySeconds : 15;
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const loop = startRunnerRefreshLoop({
      intervalMs: seconds * 1000,
      doc: document,
      win: window,
      refresh: () => {
        void fetch("/api/pipeline-live", {
          method: "POST",
          credentials: "same-origin",
          headers: { accept: "application/json" },
        }).catch(() => undefined);
      },
    });
    return () => loop.stop();
  }, [seconds, enabled]);
}
