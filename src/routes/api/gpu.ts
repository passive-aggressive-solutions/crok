import { createFileRoute } from "@tanstack/react-router";
import { applyGpuHeartbeat, ingestTokenOk, listDevices } from "@/lib/ingest";

export const Route = createFileRoute("/api/gpu")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const devices = await listDevices();
        const gpu = devices.find((d) => d.id === "gpu") ?? null;
        return Response.json(gpu);
      },
      POST: async ({ request }) => {
        if (!ingestTokenOk(request.headers.get("authorization"))) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        let body: Record<string, unknown>;
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }
        const stats = (body.stats && typeof body.stats === "object"
          ? body.stats
          : body) as Record<string, string | number>;
        const label = typeof body.label === "string" ? body.label : undefined;
        const row = await applyGpuHeartbeat(stats, label);
        return Response.json({
          ok: true,
          device: "gpu",
          live: row?.live ?? false,
          ageSec: row?.ageSec ?? null,
        });
      },
    },
  },
});
