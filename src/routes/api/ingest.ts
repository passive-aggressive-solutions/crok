import { createFileRoute } from "@tanstack/react-router";
import { applyWorkerIngest, ingestTokenOk, type WorkerIngest } from "@/lib/ingest";
import { applyRackPings } from "@/lib/pings";

export const Route = createFileRoute("/api/ingest")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        let body: WorkerIngest & { hosts?: unknown };
        try {
          body = (await request.json()) as WorkerIngest & { hosts?: unknown };
        } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }
        if ((body as { kind?: string }).kind === "pings") {
          await applyRackPings(body.hosts);
          return Response.json({ ok: true });
        }
        if (body.kind !== "heartbeat" && body.kind !== "ocr" && body.kind !== "digest" && body.kind !== "sentinel") {
          return Response.json({ error: "unknown kind" }, { status: 400 });
        }
        const row = await applyWorkerIngest(body);
        return Response.json(row);
      },
    },
  },
});