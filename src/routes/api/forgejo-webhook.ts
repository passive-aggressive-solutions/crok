import { createFileRoute } from "@tanstack/react-router";
import { readMetricsEnv } from "@/lib/pipeline-env";
import {
  MAX_WEBHOOK_BODY,
  clientRateKey,
  eventsFromWebhook,
  takeRate,
  webhookDeliveryId,
  webhookEventName,
  webhookForge,
  type RateState,
} from "@/lib/pipeline-live-core";
import { draftsFromActionRun, isActionRunEvent, parseActionRun } from "@/lib/pipeline-live-ci";
import { storeLiveDrafts } from "@/lib/pipeline-live-store";
import { forgejoWebhookOk } from "@/lib/pipeline-live-webhook";
import { refreshRunnersOnEvent } from "@/lib/pipeline-runner-refresh.server";

/**
 * Forgejo push, pull request, status, and Actions run receiver for the Live pipeline.
 * Forgejo 15 sends action_run_success, action_run_failure, and action_run_recover
 * when a whole workflow run finishes. After a run, push, or pull request event
 * the server reads that commit's check list from Forgejo (read-only token),
 * after the response is sent.
 * The body is accepted only when the shared HMAC matches. The secret is read
 * from the environment and is never written to the response or the log.
 * CROK does not call Cursor. A burst from one address is refused with 429.
 */
const rates: RateState = new Map();

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", ...extra },
  });
}

export const Route = createFileRoute("/api/forgejo-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const declared = Number(request.headers.get("content-length") || "0");
        if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BODY) {
          return json({ error: "too large" }, 413);
        }
        const body = await request.text();
        if (body.length > MAX_WEBHOOK_BODY) return json({ error: "too large" }, 413);

        const limit = takeRate(rates, clientRateKey(request.headers), Date.now());
        if (!limit.ok) {
          return json({ error: "too many" }, 429, { "retry-after": String(limit.retryAfterSec) });
        }

        const secret = readMetricsEnv().webhookSecret;
        if (!forgejoWebhookOk(secret, body, request.headers)) {
          return json({ error: "unauthorized" }, 401);
        }

        let payload: unknown;
        try {
          payload = JSON.parse(body) as unknown;
        } catch {
          return json({ error: "invalid json" }, 400);
        }

        const event = webhookEventName(request.headers);
        const forge = webhookForge(request.headers);
        const recordedAt = new Date().toISOString();
        const env = readMetricsEnv();
        const { perCheckConfigured, noteCommitChecks } = await import("@/lib/pipeline-live-ci.server");
        const perCheck = perCheckConfigured(env);
        let drafts;
        if (isActionRunEvent(event)) {
          const run = forge === "forgejo" ? parseActionRun(event, payload) : null;
          drafts = run ? draftsFromActionRun(run, { recordedAt, perCheck }) : [];
          if (drafts.length) await storeLiveDrafts(drafts);
          if (run?.sha && perCheck) {
            void noteCommitChecks({ sha: run.sha, branch: run.branch, prNumber: run.prNumber, follow: true });
          }
        } else {
          drafts = eventsFromWebhook({
            event,
            forge,
            payload,
            deliveryId: webhookDeliveryId(request.headers),
            recordedAt,
          });
          if (drafts.length) await storeLiveDrafts(drafts);
          // A push or a new pull request starts CI. Follow its checks while they run.
          const head = forge === "forgejo" && perCheck ? drafts.find((row) => row.sha.length >= 40) : undefined;
          if (head && (event === "push" || event === "pull_request")) {
            void noteCommitChecks({ sha: head.sha, branch: head.branch, prNumber: head.prNumber, follow: true });
          }
        }
        // Forgejo sends no runner event. While someone watches, re-read runners after a related event.
        refreshRunnersOnEvent();
        return json({ ok: true, accepted: drafts.length }, 200);
      },
    },
  },
});
