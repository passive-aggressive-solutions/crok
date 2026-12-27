import { createFileRoute } from "@tanstack/react-router";
import { readMetricsEnv } from "@/lib/pipeline-env";
import { clientRateKey, takeRate, type RateState } from "@/lib/pipeline-live-core";
import { currentRunnerFeedTs, setRunnerFeed } from "@/lib/pipeline-live-bus";
import { RUNNER_FEED_MAX_BODY, RUNNER_FEED_SIGNATURE_HEADER, acceptRunnerFeed, runnerFeedSecret } from "@/lib/pipeline-runner-feed";

/**
 * Runner status from the Forgejo container. The pusher there holds the only Forgejo admin
 * token; this route holds only a shared HMAC secret (CROK_RUNNER_STATUS_SECRET) and keeps
 * the latest snapshot in server memory. 404 while the secret is unset. The body is signed,
 * capped at 16 KB, checked for replay, and never logged. CROK does not call Cursor.
 */
const rates: RateState = new Map();

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...extra } });
}

export const Route = createFileRoute("/api/pipeline-runner-status")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = readMetricsEnv().runnerStatusSecret;
        if (!runnerFeedSecret(secret)) return json({ error: "not found" }, 404);
        const declared = Number(request.headers.get("content-length") || "0");
        if (Number.isFinite(declared) && declared > RUNNER_FEED_MAX_BODY) return json({ error: "too large" }, 413);
        const limit = takeRate(rates, clientRateKey(request.headers), Date.now(), 30, 60_000);
        if (!limit.ok) return json({ error: "too many" }, 429, { "retry-after": String(limit.retryAfterSec) });
        const body = await request.text();
        const result = acceptRunnerFeed({
          secret,
          contentLength: declared,
          body,
          signature: request.headers.get(RUNNER_FEED_SIGNATURE_HEADER),
          nowMs: Date.now(),
          lastTs: currentRunnerFeedTs(),
        });
        if (result.status !== 200) return json({ error: result.error }, result.status);
        setRunnerFeed(result.feed, result.ts);
        const { pushLiveRunners } = await import("@/lib/pipeline-live-store");
        void pushLiveRunners().catch(() => undefined);
        return json({ ok: true, runners: result.feed.runners.length }, 200);
      },
    },
  },
});
