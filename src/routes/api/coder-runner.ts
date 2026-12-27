import { createFileRoute } from "@tanstack/react-router";
import { authorizeRoute, bearerValue, deniedResponse } from "@/lib/route-guards";
import { getSql } from "@/lib/db";
import type { Query } from "@/lib/approvals-settings";
import {
  authenticateRunner,
  hashToken,
  parseCrokChecks,
  redactSecrets,
  type CheckView,
} from "@/lib/coder-desk-core";
import { appendLog, claimNext, cleanActiveJobId, finishJob, noteHeartbeat, runnerByHash } from "@/lib/coder-desk-store";
import { labGpuPauseFor } from "@/lib/lab-gpu-core";

/**
 * Machine route for the coder on the coder container. A signed-in person does not open
 * this. The bearer is the credential created on the Developer tab. It is
 * checked as a hash, and it only matches the coder scope.
 */
const MAX_BODY = 64 * 1024;

function checksOf(value: unknown): CheckView[] {
  if (!Array.isArray(value)) return [];
  const out: CheckView[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const name = String((item as { name?: unknown }).name ?? "");
    const status = (item as { status?: unknown }).status;
    if (!/^[a-z0-9:_-]{1,40}$/.test(name)) continue;
    if (status !== "pass" && status !== "fail") continue;
    out.push({ name, status });
    if (out.length >= 12) break;
  }
  return out;
}

export const Route = createFileRoute("/api/coder-runner")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const header = request.headers.get("authorization");
        const presented = bearerValue(header);
        const sql = await getSql();
        const q: Query = (text, params) => sql.query(text, params);
        const row = presented ? await runnerByHash(q, hashToken(presented)) : null;
        const gate = await authorizeRoute(request, {
          deviceTokenOk: (authorization) => Boolean(row) && Boolean(bearerValue(authorization)),
        });
        if (!gate.ok) return deniedResponse(gate.status);
        const auth = authenticateRunner(row);
        if (!auth.ok) return deniedResponse(auth.status);

        const text = await request.text();
        if (text.length > MAX_BODY) return Response.json({ error: "too large" }, { status: 413 });
        let body: Record<string, unknown>;
        try {
          const parsed = JSON.parse(text) as unknown;
          if (!parsed || typeof parsed !== "object") throw new Error("invalid");
          body = parsed as Record<string, unknown>;
        } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }

        const model = String(body.model ?? "");
        const version = String(body.version ?? "");
        const aiderVersion = Object.prototype.hasOwnProperty.call(body, "aiderVersion") ? String(body.aiderVersion ?? "") : null;
        const host = String(body.host ?? "");
        const op = String(body.op ?? "");

        try {
          if (op === "poll") {
            const claimed = await claimNext(q, auth.id, { model, version, aiderVersion, host }, { activeJobId: cleanActiveJobId(body.jobId) });
            if (claimed.job?.fresh) {
              const { noteCoderJob } = await import("@/lib/pipeline-live-store");
              void noteCoderJob(claimed.job.id).catch(() => {});
            }
            // Lab GPU mode pauses chat AI, so the job knows whether the card is reserved for it.
            const labGpu = claimed.job ? Boolean(await labGpuPauseFor(q, "chat")) : false;
            return Response.json({
              ok: true,
              busy: claimed.busy,
              ...(claimed.lost ? { lost: true } : {}),
              job: claimed.job
                ? {
                    id: claimed.job.id,
                    task: claimed.job.task,
                    skills: claimed.job.skills,
                    branch: claimed.job.branch,
                    engine: claimed.job.engine,
                    tier: claimed.job.tier,
                    model: claimed.job.model,
                    cancel: claimed.job.cancel,
                    fresh: claimed.job.fresh,
                    autonomy: claimed.job.autonomy,
                    labGpu,
                  }
                : null,
            });
          }
          if (op === "log") {
            await appendLog(q, auth.id, String(body.id ?? ""), String(body.text ?? ""));
            return Response.json({ ok: true });
          }
          if (op === "heartbeat") {
            await noteHeartbeat(q, auth.id, {
              model,
              version,
              aiderVersion,
              host,
              state: body.state === "busy" ? "busy" : "idle",
            });
            return Response.json({ ok: true });
          }
          if (op === "finish") {
            const logged = redactSecrets(String(body.log ?? ""));
            const checks = [...checksOf(body.checks), ...parseCrokChecks(logged)];
            const done = await finishJob(q, auth.id, {
              id: String(body.id ?? ""),
              ok: body.ok === true,
              branch: String(body.branch ?? ""),
              prUrl: String(body.prUrl ?? ""),
              checks,
              summary: String(body.summary ?? ""),
              error: String(body.error ?? ""),
              log: logged,
            });
            const { noteCoderJob } = await import("@/lib/pipeline-live-store");
            void noteCoderJob(String(body.id ?? "")).catch(() => {});
            return Response.json({ ok: true, status: done.status });
          }
        } catch (err) {
          const status = err instanceof Error && "status" in err && (err.status === 400 || err.status === 403) ? err.status : 400;
          const message = err instanceof Error ? err.message : "failed";
          return Response.json({ error: redactSecrets(message) }, { status });
        }
        return Response.json({ error: "unknown op" }, { status: 400 });
      },
    },
  },
});
