import { createFileRoute } from "@tanstack/react-router";
import { agentTokenOk } from "@/lib/storage-usage-core";
import {
  isAgentNode,
  parseAgentResult,
  parsePrunedReport,
  parseReplicationReport,
  parseSnapshotReport,
  parseTenantResult,
} from "@/lib/storage-volume-jobs-core";
import { claimJobs, finishJob } from "@/lib/storage-volume-jobs";
import { policiesForNode, saveSnapshotReport } from "@/lib/storage-volume-snapshots";
import { replicasForNode, saveReplicationReport } from "@/lib/storage-volume-replication";
import { claimTenantJobs, finishTenantJob } from "@/lib/storage-tenant";
import { mountsForNode, saveMountReport } from "@/lib/storage-volume-mounts";
import { parseMountReport } from "@/lib/storage-volume-mounts-core";

/**
 * Host volume agent (scripts/crok-volume-agent.py), phases 3–5.
 * GET  ?node=node2  -> {jobs, policies, replicas}: owner-approved jobs for that node (marks them running),
 *                     snapshot policies, and due nightly replications (node2 only).
 * POST {id, ok, quota, used, avail, message} -> job result.
 * POST {snapshots: [...], pruned?: [...]} -> latest snapshot list + pruned auto snaps.
 * Phase 7 (hosted only): GET also returns `tenants`, approved company quota changes for <pool>/tenants/<slug>;
 *   POST {tenant: {pool, dataset, ok, quota, used, avail, message}} -> result.
 * POST {replications: [{dataset, ok, snapshot, message, used, avail}]} -> nightly replicate results.
 * GET also returns mountFixes: knox/crok/*-files datasets the owner asked to mount.
 * POST {mounts: [{dataset, ok, attempted, message}]} -> doctor report. A create that is not
 * a host mount is a failed job, not this report.
 * Uses VOLUME_AGENT_TOKEN. The only destroy is pruning old automatic snapshots.
 */
function authed(request: Request) {
  return agentTokenOk(request.headers.get("authorization"), process.env.VOLUME_AGENT_TOKEN?.trim());
}

export const Route = createFileRoute("/api/volume-agent")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!authed(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
        const node = new URL(request.url).searchParams.get("node");
        if (!isAgentNode(node)) return Response.json({ error: "node must be node1 or node2" }, { status: 400 });
        return Response.json({
          jobs: await claimJobs(node),
          policies: await policiesForNode(node),
          replicas: await replicasForNode(node),
          tenants: await claimTenantJobs(node),
          mountFixes: await mountsForNode(node),
        });
      },
      POST: async ({ request }) => {
        if (!authed(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
        const node = new URL(request.url).searchParams.get("node");
        if (!isAgentNode(node)) return Response.json({ error: "node must be node1 or node2" }, { status: 400 });
        const text = await request.text();
        if (text.length > 512 * 1024) return Response.json({ error: "too large" }, { status: 413 });
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          return Response.json({ error: "invalid JSON" }, { status: 400 });
        }
        if (body && typeof body === "object" && "snapshots" in body) {
          try {
            return Response.json({
              ok: true,
              ...(await saveSnapshotReport(node, parseSnapshotReport(body), parsePrunedReport(body))),
            });
          } catch (e) {
            return Response.json({ error: e instanceof Error ? e.message : "invalid report" }, { status: 400 });
          }
        }
        if (body && typeof body === "object" && "tenant" in body) {
          try {
            return Response.json({ ok: true, ...(await finishTenantJob(node, parseTenantResult(body))) });
          } catch {
            return Response.json({ error: "invalid tenant result" }, { status: 400 });
          }
        }
        if (body && typeof body === "object" && "mounts" in body) {
          try {
            return Response.json({ ok: true, ...(await saveMountReport(node, parseMountReport(body))) });
          } catch (e) {
            return Response.json({ error: e instanceof Error ? e.message : "invalid report" }, { status: 400 });
          }
        }
        if (body && typeof body === "object" && "replications" in body) {
          try {
            return Response.json({ ok: true, ...(await saveReplicationReport(node, parseReplicationReport(body))) });
          } catch (e) {
            return Response.json({ error: "invalid report" }, { status: 400 });
          }
        }
        let result;
        try {
          result = parseAgentResult(body);
        } catch (e) {
          return Response.json({ error: e instanceof Error ? e.message : "invalid result" }, { status: 400 });
        }
        return Response.json({ ok: true, ...(await finishJob(node, result)) });
      },
    },
  },
});
